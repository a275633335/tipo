export function classifyDiskChange(
  lastSavedHash: string | undefined,
  currentHash: string,
  localDirty: boolean,
): 'none' | 'external-only' | 'conflict' {
  if (lastSavedHash !== undefined && lastSavedHash === currentHash) return 'none';
  return localDirty ? 'conflict' : 'external-only';
}
