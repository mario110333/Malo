import { useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { Button } from './ui/button';
import './ai-service-settings.css';
import { useTransientNotice } from '@/hooks/use-transient-notice';
import {
  configureAiService,
  clearAiService,
  getAiServiceStatus,
  normalizeAiEndpoint,
  testAiServiceConnection,
  validateAiServiceConfiguration,
  AiServiceError,
  type AiServiceConfig,
} from '@/lib/ai-service';
import { AI_PROVIDERS, getAiProvider, getAiReasoningLevels, getDefaultAiEffort, type AiModelInfo } from '@/lib/ai-providers';
import { AiProviderPicker } from './ai-provider-picker';
import { LocalAiServiceCheck } from './local-ai-service-check';
import type { AiSettingsDraftHandle } from './ai-settings-draft';

type ServiceDraft = {
  config: AiServiceConfig;
  key: string;
  replacingCredential: boolean;
  manualModel: boolean;
};
type ServiceFormError = { field: 'endpoint' | 'credential' | 'model' | 'connection' | 'form'; text: string };
type ServiceProfile = { config: AiServiceConfig; hasCredential: boolean };
type ServiceTarget = { provider: string; endpoint: string };
type ServiceForm = {
  stored: ServiceProfile[];
  drafts: Map<string, ServiceDraft>;
  addresses: Map<string, string>;
  target: ServiceTarget;
};
const initialForm: ServiceForm = {
  stored: [],
  drafts: new Map(),
  addresses: new Map(),
  target: { provider: AI_PROVIDERS[0].id, endpoint: AI_PROVIDERS[0].endpoint },
};

function providerId(config: AiServiceConfig) {
  return getAiProvider(config.endpoint, config.providerId)?.id ?? 'custom';
}

function endpointId(config: AiServiceConfig) {
  try { return normalizeAiEndpoint(config); }
  catch { return config.endpoint.trim(); }
}

function sameCredentialsTarget(left: AiServiceConfig, right: AiServiceConfig) {
  return endpointId(left) === endpointId(right) && providerId(left) === providerId(right);
}

function targetKey(target: ServiceTarget) {
  return target.provider + '\n' + endpointId({ endpoint: target.endpoint, model: '', providerId: target.provider });
}

function newDraft(target: ServiceTarget, profiles: ServiceProfile[]): ServiceDraft {
  const preset = AI_PROVIDERS.find(item => item.id === target.provider);
  const config = { endpoint: target.endpoint, model: preset?.models[0] ?? '', providerId: target.provider };
  const saved = profiles.find(item => sameCredentialsTarget(item.config, config));
  return { config: { ...(saved?.config ?? config), endpoint: target.endpoint }, key: '', replacingCredential: false, manualModel: false };
}

function configChanged(current: AiServiceConfig, baseline: AiServiceConfig) {
  return current.model.trim() !== baseline.model
    || current.reasoningEffort !== baseline.reasoningEffort
    || current.modelName !== baseline.modelName
    || JSON.stringify(current.modelReasoningLevels) !== JSON.stringify(baseline.modelReasoningLevels);
}

function withModelReasoning(config: AiServiceConfig, model?: AiModelInfo) {
  if (!model) return config;
  return { ...config, modelReasoningLevels: model.levels,
    reasoningEffort: config.reasoningEffort && model.levels?.includes(config.reasoningEffort) ? config.reasoningEffort : undefined };
}

function defaultAddress(stored: ServiceProfile[], id: string) {
  return stored.find(item => providerId(item.config) === id)?.config.endpoint
    ?? AI_PROVIDERS.find(item => item.id === id)?.endpoint ?? '';
}

function pending({ stored, drafts, addresses }: ServiceForm) {
  const items = new Map<string, ServiceDraft>();
  for (const [id, item] of drafts) {
    const baseline = newDraft({ provider: providerId(item.config), endpoint: item.config.endpoint }, stored);
    if (item.key.trim() || configChanged(item.config, baseline.config)) items.set(id, item);
  }
  for (const [provider, endpoint] of addresses) {
    const currentTarget = { provider, endpoint }, id = targetKey(currentTarget);
    if (id === targetKey({ provider, endpoint: defaultAddress(stored, provider) }) || items.has(id)) continue;
    const item = drafts.get(id) ?? newDraft(currentTarget, stored);
    if (!stored.some(profile => sameCredentialsTarget(profile.config, item.config))) items.set(id, item);
  }
  return items;
}

function feedback(error: unknown, context: 'connection' | 'save'): ServiceFormError {
  const code = error instanceof AiServiceError ? error.code : '';
  if (code === 'invalid-endpoint') return { field: 'endpoint', text: '请检查完整服务地址。' };
  if (code === 'invalid-config') return { field: 'model', text: '请检查模型及思考强度。' };
  if (code === 'authentication') return { field: 'credential', text: '服务拒绝访问，请检查凭据及其权限。' };
  if (code === 'config-missing') return { field: 'credential', text: '请输入此服务地址的 API 凭据。' };
  if (code === 'busy') return { field: context === 'save' ? 'form' : 'connection', text: '请先结束当前 AI 请求，再重试。' };
  if (context === 'save') {
    return { field: 'form', text: '配置未保存。请重试，原配置保留。' };
  }
  if (code === 'timeout') return { field: 'connection', text: '连接测试超时，请重试。' };
  if (code === 'rejected') return { field: 'connection', text: '服务拒绝了测试查询，请检查地址和访问权限。' };
  if (code === 'response-invalid' || code === 'response-too-large')
    return { field: 'connection', text: '已收到响应，但无法读取模型目录。' };
  return { field: 'connection', text: '未能连接服务，请检查地址和网络后重试。' };
}

export function AiServiceSettings({ t, onReturn, onWriting, ref }: {
  t: (text: string) => string;
  onReturn?: () => void;
  onWriting?: (value: boolean) => void;
  ref?: Ref<AiSettingsDraftHandle>;
}) {
  const lookup = useRef<AbortController | null>(null);
  const [form, setForm] = useState(initialForm);
  const latestForm = useRef(initialForm);
  const focusCredential = useRef(false);
  const writing = useRef(false);
  const [result, setResult] = useState<Awaited<ReturnType<typeof testAiServiceConnection>> | null>(null);
  const [checking, setChecking] = useState(false);
  const [localChecking, setLocalChecking] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<ServiceFormError | null>(null);
  const [credentialHint, setCredentialHint] = useState('');
  const [damaged, setDamaged] = useState(false);
  const errorId = useId();
  const { target, drafts, stored } = form;
  const provider = target.provider;
  const existingDraft = drafts.get(targetKey(target));
  const draft = existingDraft ? { ...existingDraft, config: { ...existingDraft.config, endpoint: target.endpoint } }
    : newDraft(target, stored);
  const { config, key, replacingCredential, manualModel } = draft;
  const saved = stored.find(item => sameCredentialsTarget(item.config, config));
  const preset = AI_PROVIDERS.find(item => item.id === provider);
  const defaultEffort = getDefaultAiEffort(config);
  const gateway = AI_PROVIDERS.find(item => item.id === preset?.gatewayId);
  const unavailable = preset?.id === 'meta';
  const address = preset?.address ?? gateway?.address;
  const models = result?.kind === 'directory' ? result.models : preset?.modelInfo ?? [];
  const known = models.find(item => item.id === config.model);
  const allowKeyless = preset?.auth === 'optional';
  const hasSavedCredential = !!saved?.hasCredential;
  const reasoningConfig = withModelReasoning(config, provider === 'lmstudio' && result?.kind === 'directory' ? known : undefined);
  const levels = getAiReasoningLevels(reasoningConfig);
  const updateForm = (update: Partial<ServiceForm>) => {
    latestForm.current = { ...latestForm.current, ...update };
    setForm(latestForm.current);
  };
  const { message, ref: noticeRef, show, clear: clearNotice } = useTransientNotice();
  useEffect(() => {
    let disposed = false;
    void getAiServiceStatus()
      .then((value) => {
        if (disposed) return;
        const stored = value.profiles.map(config => ({ config, hasCredential:
          getAiProvider(config.endpoint, config.providerId)?.auth !== 'optional' || !!value.keyedOptionalEndpoints?.includes(config.endpoint),
        }));
        updateForm({ stored, target: value.config ? { provider: providerId(value.config), endpoint: value.config.endpoint } : initialForm.target });
        setCredentialHint(
          value.credentialStorage === 'windows-protected'
            ? '凭据由 Windows 当前用户加密保管，不进入资料备份。'
            : '浏览器凭据仅保留在本次会话，重开需重新配置。',
        );
      })
      .catch(() => {
        if (!disposed) {
          setDamaged(true);
          updateForm({ target: { provider: 'custom', endpoint: '' } });
          setError({ field: 'form', text: '配置无法读取，可移除损坏配置后重新填写。' });
        }
      })
      .finally(() => {
        if (!disposed) setBusy(false);
      });
    return () => {
      disposed = true;
      lookup.current?.abort();
    };
  }, []);
  const resetLookup = () => {
    lookup.current?.abort();
    lookup.current = null;
    setResult(null);
    setChecking(false);
    setError(null);
    clearNotice();
  };
  const selectTarget = (selected: ServiceTarget, remember = false) => {
    const current = latestForm.current;
    if (selected.provider !== current.target.provider || selected.endpoint !== current.target.endpoint) {
      resetLookup();
      setLocalChecking(false);
      const addresses = remember ? new Map(current.addresses).set(selected.provider, selected.endpoint) : current.addresses;
      updateForm({ target: selected, addresses });
    }
  };
  const chooseProvider = (id: string) => {
    selectTarget({ provider: id, endpoint: latestForm.current.addresses.get(id) ?? defaultAddress(latestForm.current.stored, id) });
  };
  const setEndpoint = (endpoint: string) => {
    selectTarget({ provider, endpoint }, true);
  };
  const updateDraft = (changes: Partial<ServiceDraft>) => {
    updateForm({ drafts: new Map(latestForm.current.drafts).set(targetKey(target), { ...draft, ...changes }) });
    if (error) setError(null);
    clearNotice();
  };
  const setConfig = (value: AiServiceConfig) => updateDraft({ config: value });
  const invalidCredential = (item: ServiceDraft) => {
    const key = item.key.trim();
    if (key && (/\s/u.test(key) || Array.from(key).some(char => {
      const code = char.charCodeAt(0);
      return code < 32 || (code >= 127 && code <= 159);
    })))
      return { field: 'credential', text: 'API 凭据中不能有空格或控制字符。' } as const;
    const optional = getAiProvider(item.config.endpoint, item.config.providerId)?.auth === 'optional';
    if (!key && !optional && !latestForm.current.stored.some(profile => profile.hasCredential && sameCredentialsTarget(profile.config, item.config)))
      return { field: 'credential', text: '请输入此服务地址的 API 凭据。' } as const;
  };
  const checkConnection = async () => {
    if (lookup.current || localChecking || writing.current) return;
    try { normalizeAiEndpoint(config); }
    catch (error) { setError(feedback(error, 'connection')); return; }
    const credentialError = invalidCredential(draft);
    if (credentialError) { setError(credentialError); return; }
    const controller = new AbortController();
    lookup.current = controller;
    setChecking(true);
    setResult(null);
    setError(null);
    clearNotice();
    try {
      const verified = await testAiServiceConnection(config, key.trim() || undefined, controller.signal);
      if (controller.signal.aborted) return;
      setResult(verified);
    } catch (error) {
      if (!controller.signal.aborted) setError(feedback(error, 'connection'));
    } finally {
      if (lookup.current === controller) {
        lookup.current = null;
        setChecking(false);
      }
    }
  };
  const save = async (all: boolean) => {
    if (writing.current || busy) return false;
    const selected = new Map<string, ServiceDraft>();
    const activeId = targetKey(target);
    const unsaved = pending(latestForm.current);
    if (!all || unsaved.has(activeId)) selected.set(activeId, draft);
    if (all) for (const [id, item] of unsaved) if (id !== activeId) selected.set(id, item);
    if (!selected.size) return true;
    if (checking || localChecking) {
      setError({ field: 'form', text: '连接或版本检查仍在进行，请稍后保存。' });
      return false;
    }
    const showForDraft = (item: ServiceDraft, message: ServiceFormError) => {
      selectTarget({ provider: providerId(item.config), endpoint: item.config.endpoint });
      setError(message);
    };
    const prepared = [];
    const endpointProviders = new Map<string, string>();
    for (const [id, item] of selected) {
      const key = item.key.trim() || undefined;
      const credentialError = invalidCredential(item);
      if (credentialError) { showForDraft(item, credentialError); return false; }
      try {
        const match = id === activeId && provider === 'lmstudio' && result?.kind === 'directory'
          ? result.models.find(model => model.id === item.config.model) : undefined;
        const candidate = withModelReasoning(item.config, match);
        const safe = validateAiServiceConfiguration(candidate, key);
        const previousProvider = endpointProviders.get(safe.endpoint);
        if (previousProvider && previousProvider !== providerId(safe)) {
          showForDraft(item, { field: 'form', text: '两项草稿使用同一地址。请分别确认要保存的服务。' });
          return false;
        }
        endpointProviders.set(safe.endpoint, providerId(safe));
        prepared.push({ id, item, key, safe });
      } catch (error) { showForDraft(item, feedback(error, 'save')); return false; }
    }
    setError(null);
    clearNotice();
    writing.current = true;
    setBusy(true);
    onWriting?.(true);
    try {
      for (const { id, item, key, safe } of prepared) {
        try {
          const hasCredential = !!key || latestForm.current.stored.some(profile => profile.hasCredential && sameCredentialsTarget(profile.config, safe));
          await configureAiService(safe, key, id === activeId ? 'activate' : 'store');
          const previous = latestForm.current, updated = new Map(previous.drafts);
          updated.delete(id);
          updateForm({ drafts: updated, stored: [{ config: safe, hasCredential }, ...previous.stored.filter(profile => profile.config.endpoint !== safe.endpoint)] });
        } catch (error) {
          showForDraft(item, feedback(error, 'save'));
          return false;
        }
      }
      setDamaged(false);
      show('已保存 AI 配置');
      return true;
    } finally {
      writing.current = false;
      onWriting?.(false);
      setBusy(false);
    }
  };
  useImperativeHandle(ref, () => ({ isDirty: () => pending(latestForm.current).size > 0, save: () => save(true) }));
  const clear = async () => {
    if (checking || localChecking || writing.current) return;
    resetLookup();
    writing.current = true;
    setBusy(true);
    onWriting?.(true);
    try {
      await clearAiService(damaged ? undefined : saved?.config.endpoint);
      const previous = latestForm.current;
      const drafts = new Map(previous.drafts), addresses = new Map(previous.addresses);
      drafts.delete(targetKey(target));
      addresses.delete(provider);
      updateForm({ stored: damaged ? [] : previous.stored.filter(item => item !== saved), drafts, addresses });
      setDamaged(false);
      show('AI 配置与凭据已移除。');
    } catch (error) {
      setError(error instanceof AiServiceError && error.code === 'busy'
        ? feedback(error, 'save') : { field: 'form', text: '未能移除配置，请稍后重试。' });
    } finally {
      writing.current = false;
      onWriting?.(false);
      setBusy(false);
    }
  };
  const fieldError = (field: ServiceFormError['field']) => error?.field === field
    && <p className="setting-help ai-service-error" role="alert" id={errorId}>{t(error.text)}</p>;
  const fieldState = (field: ServiceFormError['field']) => error?.field === field
    ? { 'aria-invalid': true, 'aria-describedby': errorId } : {};
  const cancelReplacement = () => {
    resetLookup();
    focusCredential.current = true;
    updateDraft({ key: '', replacingCredential: false });
  };
  const focusChangedCredentialField = (element: HTMLElement | null) => {
    if (!element || !focusCredential.current) return;
    focusCredential.current = false;
    element.focus({ preventScroll: true });
  };
  const saveButton = <Button variant={onReturn ? 'default' : 'outline'}
    disabled={busy || checking || localChecking || unavailable || damaged || (!hasSavedCredential && !allowKeyless && !key.trim())
      || !config.endpoint.trim() || !config.model.trim()}
    onClick={() => void save(false).then(saved => { if (saved) onReturn?.(); })}>{t(onReturn ? '保存并返回' : '保存 AI 配置')}</Button>;
  const removeButton = <Button variant="ghost" disabled={busy || checking || localChecking || (!saved && !damaged)}
    onClick={() => void clear()}>{t('移除 AI 配置')}</Button>;
  return (
    <section
      className="settings-section ai-service-settings"
      aria-label={t('可选联网 AI')}
    >
      <AiProviderPicker value={provider} disabled={busy} onChange={chooseProvider} t={t}/>
      {unavailable && <p className="setting-help">{t('Llama 权重可通过本机运行或托管平台使用。')}
        <Button variant="outline" onClick={() => chooseProvider('ollama')}>Ollama</Button>
        {preset?.source && <a href={preset.source} target="_blank" rel="noopener noreferrer">{t('官方说明')}</a>}</p>}
      {!unavailable && <>
      {gateway && <p className="setting-help">{t('服务平台')} · {t(gateway.name)}</p>}
      {!!address && <div className="field-label general-field">
        <label className="ai-service-field">
          <span>{t('完整服务地址')}</span>
          <input
            aria-label={t('AI 服务地址')}
            type="url"
            value={config.endpoint}
            placeholder="https://…/v1/chat/completions"
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            onChange={(event) => setEndpoint(event.target.value)}
            {...fieldState('endpoint')}
          />
        </label>
        {fieldError('endpoint')}
      </div>}
      {models.length > 0 && <label className="field-label general-field"><span>{t('模型')}</span>
        <select aria-label={t('选择模型')} value={manualModel || !known ? '__manual' : config.model} disabled={busy} {...fieldState('model')} onChange={event => {
          const item = models.find(model => model.id === event.target.value);
          updateDraft({ manualModel: !item, ...(item ? { config: { ...config, model: item.id, modelName: item.name,
            modelReasoningLevels: provider === 'lmstudio' ? item.levels : undefined, reasoningEffort: undefined } } : {}) });
        }}>
          {models.map(item => <option key={item.id} value={item.id}>{preset?.modelInfo.find(model => model.id === item.id)?.name || item.name || item.id}</option>)}
          <option value="__manual">{t('手动填写型号')}</option>
        </select></label>}
      {(manualModel || !known) && <label className="field-label general-field">
        <span>{t('模型')}</span>
        <input
          aria-label={t('AI 模型')}
          value={config.model}
          autoComplete="off"
          spellCheck={false}
          disabled={busy}
          {...fieldState('model')}
          onChange={(event) =>
            setConfig({ ...config, model: event.target.value, modelName: undefined, modelReasoningLevels: undefined, reasoningEffort: undefined })
          }
        />
      </label>}
      {fieldError('model')}
      {levels.length > 0 && <label className="field-label general-field"><span>{t('思考强度')}</span>
        <select value={reasoningConfig.reasoningEffort ?? defaultEffort ?? ''} disabled={busy} onChange={event => setConfig({ ...reasoningConfig, reasoningEffort: event.target.value===defaultEffort ? undefined : event.target.value || undefined })}>
          {!defaultEffort && <option value="">{t('自动')}</option>}{levels.map(level => <option key={level} value={level}>{level}{level===defaultEffort ? ' · '+t('默认') : ''}</option>)}
        </select></label>}
      {hasSavedCredential && !replacingCredential ? <div className="field-label general-field">
        <span>{t('API 凭据')}</span>
        <div className="ai-credential-status" {...fieldState('credential')}>
          <span aria-label={t('已保存凭据')}>•••• ••••</span>
          <Button variant="outline" disabled={busy} ref={focusChangedCredentialField} onClick={() => {
            focusCredential.current = true;
            updateDraft({ replacingCredential: true });
          }}>{t('更换')}</Button>
        </div>
        {fieldError('credential')}
      </div> : <div className="field-label general-field">
        <label className="ai-service-field">
          <span>{t(hasSavedCredential ? '新凭据（留空沿用）' : allowKeyless ? 'API 凭据（可选）' : 'API 凭据')}</span>
          <input
            aria-label={t('AI API 凭据')}
            ref={focusChangedCredentialField}
            type="password"
            value={key}
            maxLength={4096}
            autoComplete="new-password"
            disabled={busy}
            {...fieldState('credential')}
            onChange={(event) => { resetLookup(); updateDraft({ key: event.target.value }); }}
          />
        </label>
        {hasSavedCredential && <Button variant="ghost" disabled={busy} onClick={cancelReplacement}>{t('取消更换')}</Button>}
        {fieldError('credential')}
      </div>}
      <div className="ai-connection-check">
        <Button variant="outline" disabled={busy || checking || localChecking || damaged}
          onClick={() => void checkConnection()}>{t(checking ? '正在测试连接…' : '测试连接')}</Button>
        {fieldError('connection')}
        {!address && fieldError('endpoint')}
        {result && <output className="setting-help">{t(result.kind === 'endpoint'
          ? '端点有响应。凭据权限与生成能力仍未验证。'
          : result.kind === 'fields'
            ? '表单格式通过。该地址不支持模型目录查询，连接与权限仍未验证。'
            : result.models.some(item => item.id === config.model.trim())
              ? '模型目录可读，已列出所选模型。生成能力仍未验证。'
              : !result.models.length ? '模型目录可读，未返回可选模型。生成能力仍未验证。'
                : config.model.trim() ? '模型目录可读，未列出所填模型。生成能力仍未验证。'
                  : '模型目录可读。请选择模型。')}</output>}
      </div>
      <LocalAiServiceCheck key={provider + '\n' + config.endpoint} provider={provider} endpoint={config.endpoint} t={t}
        disabled={busy || checking} onChecking={setLocalChecking}/>
      {(provider === 'bedrock' || provider === 'nova') && <p className="setting-help">{t('填写 Bedrock 区域端点和 Bedrock API key。模型可使用推理配置 ID。')}</p>}
      {provider === 'vertex' && <p className="setting-help">{t('项目端点使用 Google Cloud OAuth 访问令牌。Express 端点使用 Google Cloud API key。')}</p>}
      {provider === 'vertex' && <details className="setting-help"><summary>{t('端点示例')}</summary>
        <code>https://aiplatform.googleapis.com/v1/projects/YOUR_PROJECT/locations/global</code>
        <code>https://aiplatform.googleapis.com/v1/publishers/google</code></details>}
      {provider === 'spark' && <p className="setting-help">{t('填写讯飞控制台该服务的 APIPassword。')}</p>}
      {preset?.keyUrl && !saved && <a className="ai-key-link" href={preset.keyUrl}
        target="_blank" rel="noopener noreferrer">{preset.id === 'deepseek' ? t('获取 DeepSeek API 密钥') : t('获取 API 密钥')}</a>}
      {preset?.source && !preset.keyUrl && <a className="ai-key-link" href={preset.source} target="_blank" rel="noopener noreferrer">{t('官方说明')}</a>}
      <details className="setting-help">
        <summary>{t('服务与隐私')}</summary>
        <p>{t('工具会发送当前选择的文字范围与提示词。资料问答与提取会发送所选片段、来源信息和你的要求。')}</p>
        <p>{t('图片任务会发送预览中的图片和要求。使用离线 OCR 后可只发送核对过的文字。')}</p>
        <p>{t('费用和数据保留由服务提供方决定。测试连接不会生成内容。')}</p>
        {credentialHint && <p>{t(credentialHint)}</p>}
      </details>
      </>}
      {fieldError('form')}
      <div className="update-actions">{saveButton}{(saved || damaged) && removeButton}
        {onReturn && <Button variant="ghost" disabled={busy} onClick={onReturn}>{t('取消')}</Button>}
      </div>
      {/* Keep the live region in the layout. Dismissing a notice on pointerdown
          must not move the credential button away from the subsequent click. */}
      <output className="setting-help" ref={noticeRef} style={{ minHeight: '1lh' }}>
        {message && t(message)}
      </output>
    </section>
  );
}
