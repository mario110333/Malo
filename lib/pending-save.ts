export type PendingSave = {
  requestId: string;
  hostSessionId: string;
  frontendEpoch: string;
  ownerId: string;
  targetPath: string;
  submittedDigest: string;
  outcome: 'unknown';
};
export function validatePendingSave(value: unknown): asserts value is PendingSave {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid-pending-save');
  const item=value as Record<string,unknown>;
  const identifier=(value:unknown)=>typeof value==='string'&&value.length>0&&value.length<=128&&!Array.from(value).some(character=>character.charCodeAt(0)<32||character.charCodeAt(0)===127);
  if (Object.keys(item).some(key=>!['requestId','hostSessionId','frontendEpoch','ownerId','targetPath','submittedDigest','outcome'].includes(key)) || !['requestId','hostSessionId','frontendEpoch','ownerId'].every(key=>identifier(item[key])) || typeof item.targetPath!=='string' || !item.targetPath || item.targetPath.length>32767 || !/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+(?:[\\/]|$))/i.test(item.targetPath) || item.targetPath.split(/[\\/]/).some(part=>part==='.'||part==='..') || Array.from(item.targetPath).some(character=>character.charCodeAt(0)<32) || typeof item.submittedDigest!=='string' || !/^[a-f0-9]{64}$/.test(item.submittedDigest) || item.outcome!=='unknown') throw new Error('invalid-pending-save');
}
