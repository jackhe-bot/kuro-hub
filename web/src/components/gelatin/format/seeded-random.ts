export function hashText(text: string): number {
  let hash = 0x81_1c_9d_c5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01_00_01_93);
  }
  return hash >>> 0;
}

export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export function hashInts(a: number, b: number): number {
  let hash = Math.imul(a ^ 0x9e_37_79_b9, 0x85_eb_ca_6b);
  hash = Math.imul(hash ^ (hash >>> 13) ^ b, 0xc2_b2_ae_35);
  hash ^= hash >>> 16;
  return hash >>> 0;
}
