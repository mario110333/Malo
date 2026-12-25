export type AiSettingsDraftHandle = {
  isDirty: () => boolean;
  save: () => boolean | Promise<boolean>;
};
