/** A reversible, collision-free display encoding of the existing 128-bit UUID. */
export function taskDisplayId(uuid: string): string {
  const hex = uuid.replaceAll('-', '')
  if (!/^[0-9a-f]{32}$/i.test(hex)) return uuid
  return `TSK-${BigInt(`0x${hex}`).toString(36).toUpperCase().padStart(25, '0')}`
}
