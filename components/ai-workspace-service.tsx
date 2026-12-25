/* oxlint-disable jsx-a11y/prefer-tag-over-role -- This listbox renders model IDs and reasoning marks alongside each option. */
import { isCompositionKey } from '@/lib/keyboard-composition';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import {
  Check,
  ChevronDown,
  RefreshCw,
  Search,
  Settings2,
} from 'lucide-react';
import {
  AI_SERVICE_CHANGED,
  configureAiService,
  discoverAiModels,
  getAiServiceStatus,
  type AiServiceStatus,
  type AiServiceConfig,
} from '@/lib/ai-service';
import {
  getAiProvider,
  getAiReasoningLevels,
  getDefaultAiEffort,
  getAiModelName,
  type AiModelInfo,
} from '@/lib/ai-providers';
import { ProviderIcon } from './ai-provider-icon';
import './ai-workspace-service.css';

export function useWorkspaceService(open: boolean) {
  const session = useMemo(() => (open ? {} : null), [open]);
  const [seen, setSeen] = useState<{
    session: object;
    status: AiServiceStatus | null;
  } | null>(null);
  useEffect(() => {
    if (!session) return;
    let request: AbortController;
    const update = () => {
      request?.abort();
      const current = new AbortController();
      request = current;
      void getAiServiceStatus(current.signal)
        .then((status) => {
          if (!current.signal.aborted) setSeen({ session, status });
        })
        .catch(() => {
          if (!current.signal.aborted) setSeen({ session, status: null });
        });
    };
    update();
    window.addEventListener(AI_SERVICE_CHANGED, update);
    return () => {
      request.abort();
      window.removeEventListener(AI_SERVICE_CHANGED, update);
    };
  }, [session]);
  return seen?.session === session ? seen?.status : undefined;
}

const ordinalLevels = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const modeOrder = [
  'none',
  'off',
  'disabled',
  'false',
  'no_think',
  'auto',
  'on',
  'enabled',
  'true',
  ...ordinalLevels,
];
function levelOrder(value: string) {
  const index = modeOrder.indexOf(value.toLowerCase());
  return index < 0 ? modeOrder.length : index;
}

type Menu = 'models' | 'effort';
type Catalog = { endpoint: string; items: AiModelInfo[] };

function EffortOptions({
  levels,
  effort,
  defaultLabel,
  defaultEffort,
  autoLabel,
  changing,
  select,
}: {
  levels: readonly string[];
  effort?: string;
  defaultLabel: string;
  defaultEffort?: string;
  autoLabel:string;
  changing: boolean;
  select: (value?: string) => void;
}) {
  return (defaultEffort ? levels : [undefined, ...levels]).map((level) => (
    <button
      type="button"
      role="option"
      key={level ?? ''}
      disabled={changing}
      tabIndex={level === effort ? 0 : -1}
      aria-selected={level === effort}
      onClick={() => select(level)}
    >
      <span>{level ?? autoLabel}</span>{level && level===defaultEffort && <small>{defaultLabel}</small>}
      {level === effort && <Check size={15} aria-hidden="true" />}
    </button>
  ));
}

export function AiWorkspaceService({
  status,
  onSettings,
  disabled,
  t,
}: {
  status: AiServiceStatus | null | undefined;
  onSettings: () => void;
  disabled: boolean;
  t: (value: string) => string;
}) {
  const config = status?.config;
  const provider = config
    ? getAiProvider(config.endpoint, config.providerId)
    : undefined;
  const [menu, setMenu] = useState<Menu | null>(null);
  const [filter, setFilter] = useState(''),
    [visibleCount, setVisibleCount] = useState(100);
  const [error, setError] = useState(''),
    [changing, setChanging] = useState(false);
  const [catalog, setCatalog] = useState<Catalog | null>(null),
    [discovering, setDiscovering] = useState(false);
  const modelButton = useRef<HTMLButtonElement>(null),
    effortButton = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null),
    lookup = useRef<AbortController | null>(null);
  const popupId = useId();
  const endpoint = config?.endpoint;
  const found = catalog?.endpoint === endpoint ? catalog?.items : undefined;
  const models = useMemo(() => {
    if (!config) return [];
    const entries = new Map<string, AiModelInfo>();
    for (const item of provider?.modelInfo ?? []) entries.set(item.id, item);
    for (const item of found ?? [])
      entries.set(item.id, {
        ...item,
        name: entries.get(item.id)?.name ?? item.name,
      });
    const current = entries.get(config.model);
    entries.set(config.model, {
      ...current,
      id: config.model,
      name: current?.name || getAiModelName(config),
    });
    return [...entries.values()];
  }, [config, provider, found]);
  const query = filter.trim().toLowerCase();
  const matches = useMemo(
    () =>
      query
        ? models.filter((item) =>
            ((item.name ?? '') + ' ' + item.id).toLowerCase().includes(query),
          )
        : models,
    [models, query],
  );
  const local =
    provider?.id === 'lmstudio'
      ? found?.find((item) => item.id === config?.model)
      : undefined;
  const supportedLevels = local
    ? (local.levels ?? [])
    : config
      ? getAiReasoningLevels(config)
      : [];
  const levels = [...supportedLevels].sort(
    (a, b) => levelOrder(a) - levelOrder(b),
  );
  const hasSearch = models.length > 5;
  const canDiscover =
    (!provider || !!provider.discovery) &&
    !endpoint?.endsWith('/v1/publishers/google');
  const close = (focus: boolean) => {
    const button =
      menu === 'effort' ? effortButton.current : modelButton.current;
    if (popup.current?.matches(':popover-open')) popup.current.hidePopover();
    setMenu(null);
    if (focus) button?.focus({ preventScroll: true });
  };
  const toggle = (kind: Menu) => {
    if (menu === kind) {
      close(true);
      return;
    }
    setFilter('');
    setVisibleCount(100);
    setError('');
    setMenu(kind);
  };
  useLayoutEffect(() => {
    const el = popup.current,
      trigger = menu === 'models' ? modelButton.current : effortButton.current;
    if (!menu || !el || !trigger || disabled || !endpoint) return;
    const panel =
      trigger.closest<HTMLElement>('.ai-workspace-panel') ??
      trigger.closest('dialog');
    if (!panel) return;
    el.showPopover();
    const position = () => {
      const a = trigger.getBoundingClientRect(),
        bounds = panel.getBoundingClientRect(),
        pad = 6;
      const left = Math.max(0, bounds.left) + pad,
        right = Math.min(innerWidth, bounds.right) - pad;
      const modal = panel.matches(':modal');
      const top = (modal ? Math.max(0, bounds.top) : 0) + pad,
        bottom =
          (modal ? Math.min(innerHeight, bounds.bottom) : innerHeight) - pad;
      const width = Math.min(
        menu === 'models' ? 390 : Math.max(192, (levels.length + 1) * 65),
        Math.max(1, right - left),
      );
      const lower = Math.max(0, bottom - a.bottom - pad),
        upper = Math.max(0, a.top - top - pad);
      const above = lower < (menu === 'models' ? 260 : 190) && upper > lower;
      el.style.width = width + 'px';
      const available = Math.max(1, above ? upper : lower);
      el.toggleAttribute('data-tight', available < 182);
      el.style.maxHeight =
        Math.min(available, menu === 'models' ? 450 : 320) + 'px';
      el.style.left =
        Math.max(
          left,
          Math.min(menu === 'effort' ? a.right - width : a.left, right - width),
        ) + 'px';
      el.style.top =
        (above ? a.top - pad - el.offsetHeight : a.bottom + pad) + 'px';
    };
    position();
    const first =
      el.querySelector<HTMLElement>(
        '[type=search],[role=option][aria-selected=true]',
      ) ?? el.querySelector<HTMLElement>('[role=option],button');
    first?.focus({ preventScroll: true });
    first?.scrollIntoView({ block: 'nearest' });
    const observer = new ResizeObserver(position);
    observer.observe(panel);
    observer.observe(el);
    const onScroll = (event: Event) => {
      if (!(event.target instanceof Node) || !el.contains(event.target))
        position();
    };
    window.addEventListener('resize', position);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [menu, disabled, endpoint, levels.length]);
  useEffect(
    () => () => {
      lookup.current?.abort();
    },
    [endpoint],
  );
  const refresh = async () => {
    if (!config || disabled || discovering) return;
    lookup.current?.abort();
    const request = new AbortController();
    lookup.current = request;
    setDiscovering(true);
    setError('');
    try {
      const items = await discoverAiModels(config, undefined, request.signal);
      if (!request.signal.aborted)
        setCatalog({ endpoint: config.endpoint, items });
    } catch {
      if (!request.signal.aborted)
        setError('读取模型列表失败，可在服务设置中填写模型 ID。');
    } finally {
      if (lookup.current === request) setDiscovering(false);
    }
  };
  const save = async (next: AiServiceConfig) => {
    if (changing || disabled) return;
    setChanging(true);
    setError('');
    try {
      await configureAiService(next);
    } catch {
      setError('切换未完成，请检查服务配置。');
    } finally {
      setChanging(false);
    }
  };
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isCompositionKey(event.nativeEvent)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    const target = event.target as HTMLElement;
    const fromSearch = target.matches('input[type=search]');
    if (!target.matches('[role=option]') && !fromSearch) return;
    if (
      !(
        fromSearch
          ? ['ArrowDown', 'ArrowUp']
          : ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End']
      ).includes(event.key)
    )
      return;
    const options = [
      ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
        '[role=option]:not(:disabled)',
      ),
    ];
    if (!options.length) return;
    event.preventDefault();
    const current = options.indexOf(target as HTMLButtonElement);
    const index =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? options.length - 1
          : (event.key === 'ArrowDown' || event.key === 'ArrowRight')
            ? (current + 1) % options.length
            : current <= 0
              ? options.length - 1
              : current - 1;
    options[index].focus();
  };
  if (!config)
    return (
      <button
        type="button"
        className="ai-workspace-setup"
        onClick={onSettings}
        disabled={disabled || status === undefined}
      >
        <Settings2 size={15} aria-hidden="true" />
        {t(
          status === undefined
            ? '正在读取服务…'
            : status === null
              ? '检查 AI 配置'
              : '配置 AI 服务',
        )}
      </button>
    );
  const modelName = getAiModelName(config),
    effort = levels.includes(config.reasoningEffort ?? '')
      ? config.reasoningEffort
      : undefined;
  const defaultEffort=getDefaultAiEffort(config);
  const currentEffort = effort || defaultEffort || t('自动');
  const open =
    !disabled &&
    (menu === 'models' || (menu === 'effort' && levels.length > 0));
  const selectEffort = (level: string | undefined) => {
    close(true);
    if (level !== effort)
      void save({
        ...config,
        modelReasoningLevels: local
          ? local.levels
          : config.modelReasoningLevels,
        reasoningEffort: level===defaultEffort ? undefined : level,
      });
  };
  return (
    <div className="ai-service-strip">
      <button
        ref={modelButton}
        className="ai-model-trigger"
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-label={t('选择模型') + ' · ' + modelName}
        aria-expanded={menu === 'models' && open}
        aria-controls={menu === 'models' && open ? popupId : undefined}
        title={
          (provider ? t(provider.name) : new URL(config.endpoint).host) +
          ' · ' +
          config.model
        }
        onClick={() => toggle('models')}
        onKeyDown={(event) => {
          if (isCompositionKey(event.nativeEvent)) return;
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            if (!open) toggle('models');
          }
        }}
      >
        <ProviderIcon id={provider?.id ?? 'custom'} size={22} />
        <strong>{modelName}</strong>
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      {levels.length > 0 && (
        <button
          ref={effortButton}
          type="button"
          className="ai-effort-trigger"
          disabled={disabled}
          aria-haspopup="listbox"
          aria-label={t('思考强度') + ' · ' + currentEffort}
          aria-expanded={menu === 'effort' && open}
          aria-controls={menu === 'effort' && open ? popupId : undefined}
          title={t('思考强度') + ' · ' + currentEffort}
          onClick={() => toggle('effort')}
          onKeyDown={(event) => {
            if (isCompositionKey(event.nativeEvent)) return;
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              if (!open) toggle('effort');
            }
          }}
        >
          <span>{currentEffort}</span>
          <ChevronDown size={12} aria-hidden="true" />
        </button>
      )}
      {open && (
        // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- Runtime role is the model dialog or keyboard-operated effort listbox.
        <div
          key={menu}
          id={popupId}
          ref={popup}
          popover="auto"
          className={'ai-service-popup ai-service-popup-' + menu}
          role={menu === 'models' ? 'dialog' : 'listbox'}
          aria-label={t(menu === 'models' ? '选择模型' : '思考强度')}
          onKeyDown={keys}
          onToggle={(event) => {
            if (
              event.newState === 'closed' &&
              event.currentTarget === popup.current &&
              !event.currentTarget.matches(':popover-open')
            )
              setMenu(null);
          }}
          onBlurCapture={(event) => {
            const next = event.relatedTarget;
            if (
              next instanceof Node &&
              !event.currentTarget.contains(next) &&
              !modelButton.current?.contains(next) &&
              !effortButton.current?.contains(next)
            )
              close(false);
          }}
        >
          {menu === 'models' ? (
            <>
              {(status?.profiles.length ?? 0) > 1 && (
                <label className="ai-profile-choice">
                  <span>{t('服务提供方')}</span>
                  <select
                    aria-label={t('服务提供方')}
                    value={config.endpoint}
                    disabled={changing}
                    onChange={(e) => {
                      const next = status?.profiles.find(
                        (p) => p.endpoint === e.target.value,
                      );
                      if (next) {
                        setFilter('');
                        setVisibleCount(100);
                        void save(next);
                      }
                    }}
                  >
                    {status?.profiles.map((item) => {
                      const known = getAiProvider(
                        item.endpoint,
                        item.providerId,
                      );
                      const duplicates =
                        status.profiles.filter(
                          (p) =>
                            getAiProvider(p.endpoint, p.providerId)?.id ===
                            known?.id,
                        ).length > 1;
                      const brand = known
                        ? t(known.name)
                        : new URL(item.endpoint).host;
                      return (
                        <option key={item.endpoint} value={item.endpoint}>
                          {brand}
                          {duplicates
                            ? ' · ' +
                              new URL(item.endpoint).host +
                              new URL(item.endpoint).pathname
                            : ''}
                        </option>
                      );
                    })}
                  </select>
                </label>
              )}
              {hasSearch && (
                <label className="ai-model-search">
                  <Search size={15} aria-hidden="true" />
                  <input
                    type="search"
                    aria-label={t('查找模型')}
                    placeholder={t('查找模型')}
                    value={filter}
                    onChange={(e) => {
                      setFilter(e.target.value);
                      setVisibleCount(100);
                    }}
                  />
                </label>
              )}
              <div
                className="ai-model-options"
                role="listbox"
                aria-label={t('选择模型')}
              >
                {matches.slice(0, visibleCount).map((item) => (
                  <button
                    type="button"
                    key={item.id}
                    role="option"
                    aria-selected={item.id === config.model}
                    disabled={changing}
                    tabIndex={
                      item.id === config.model || matches[0] === item ? 0 : -1
                    }
                    title={item.id}
                    onClick={() => {
                      close(true);
                      const learned =
                        provider?.id === 'lmstudio'
                          ? found?.find((model) => model.id === item.id)
                          : undefined;
                      if (item.id !== config.model || learned)
                        void save({
                          ...config,
                          model: item.id,
                          modelName: item.name ?? item.id,
                          modelReasoningLevels: learned?.levels,
                          reasoningEffort:
                            item.id === config.model &&
                            config.reasoningEffort &&
                            learned?.levels?.includes(config.reasoningEffort)
                              ? config.reasoningEffort
                              : undefined,
                        });
                    }}
                  >
                    <span className="ai-model-text">
                      <span>{item.name || item.id}</span>
                      {item.name && item.name !== item.id && (
                        <small>{item.id}</small>
                      )}
                    </span>
                    {item.id === config.model && (
                      <Check size={15} aria-hidden="true" />
                    )}
                  </button>
                ))}
              </div>
              {!matches.length && <output>{t('没有匹配的模型')}</output>}
              {matches.length > visibleCount && (
                <button
                  type="button"
                  className="ai-model-more"
                  onClick={() => setVisibleCount((n) => n + 100)}
                >
                  {t('显示更多型号')}
                </button>
              )}
              <div className="ai-service-menu-actions">
                {canDiscover && (
                  <button
                    type="button"
                    disabled={changing || discovering}
                    onClick={() => void refresh()}
                  >
                    <RefreshCw size={14} aria-hidden="true" />
                    {t(discovering ? '正在读取模型…' : '读取服务模型列表')}
                  </button>
                )}
                <button
                  type="button"
                  disabled={changing}
                  onClick={() => {
                    close(true);
                    onSettings();
                  }}
                >
                  <Settings2 size={14} aria-hidden="true" />
                  {t('管理 AI 服务')}
                </button>
              </div>
            </>
          ) : (
            <EffortOptions
              levels={levels}
              effort={effort??defaultEffort}
              defaultEffort={defaultEffort}
              defaultLabel={t('默认')}
              autoLabel={t('自动')}
              changing={changing}
              select={selectEffort}
            />
          )}
          {error && <output role="alert">{t(error)}</output>}
        </div>
      )}
      {error && !open && (
        <output className="ai-service-error" role="alert">
          {t(error)}
        </output>
      )}
    </div>
  );
}
