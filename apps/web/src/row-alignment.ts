type Raster = Pick<ImageData, "width" | "height" | "data">;

/** Ключ строки служит только для поиска кандидатов. Перед сдвигом проверяем все каналы. */
function fingerprints(image: Raster) {
  const rows = new Uint32Array(image.height);
  const stride = image.width * 4;
  for (let y = 0; y < image.height; y++) {
    let value = 0;
    for (let i = y * stride; i < (y + 1) * stride; i += 4) {
      const rgb =
        (image.data[i]! << 16) | (image.data[i + 1]! << 8) | image.data[i + 2]!;
      value = Math.imul(value ^ rgb, 16777619);
    }
    rows[y] = value;
  }
  return rows;
}
function uniqueRows(rows: Uint32Array) {
  const index = new Map<number, number>();
  rows.forEach((value, i) => index.set(value, index.has(value) ? -1 : i));
  return index;
}
function same(a: Raster, b: Raster, old: number, y: number) {
  const stride = a.width * 4;
  for (let x = 0; x < stride; x++) {
    if (a.data[old * stride + x] !== b.data[y * stride + x]) return false;
  }
  return true;
}

/** Находим непересекающиеся серии общих строк. Однотонные и повторяющиеся полосы не задают сдвиг. */
export function alignment(a: Raster, b: Raster) {
  const left = fingerprints(a),
    right = fingerprints(b);
  const index = uniqueRows(left),
    current = uniqueRows(right);
  const offsets = new Int32Array(b.height);

  let delta = 0;
  let consumed = 0;
  for (let y = 0; y < b.height; y++) {
    const key = right[y]!;
    const old = index.get(key);
    if (old === undefined || old < consumed || current.get(key) !== y) continue;
    if (old === y - delta) {
      consumed = old + 1;
      continue;
    }
    if (y + 4 > b.height || old + 4 > a.height) continue;
    if (
      ![0, 1, 2, 3].every(
        (n) => left[old + n] === right[y + n] && same(a, b, old + n, y + n),
      )
    )
      continue;
    // Не маскируем перестановку элементов одним совпадением далеко от текущей строки.
    if (
      old > y - delta &&
      y + old - (y - delta) < b.height &&
      right[y + old - (y - delta)] === left[y - delta]
    )
      continue;
    offsets[y] = y - old - delta;
    delta = y - old;
    consumed = old + 1;
  }
  let shift = 0;
  for (let y = 0; y < b.height; y++) {
    shift += offsets[y]!;
    offsets[y] = shift;
  }
  return offsets;
}
