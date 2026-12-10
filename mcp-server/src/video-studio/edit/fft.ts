/** In-place, unnormalised forward FFT. Buffers can be reused between STFT frames. */
export function fft(real: Float64Array, imag: Float64Array): void {
  const n = real.length;
  if (!n || (n & (n - 1)) || imag.length !== n) throw new RangeError('FFT requires equal power-of-two buffers');
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      [real[i], real[j]] = [real[j], real[i]];
      [imag[i], imag[j]] = [imag[j], imag[i]];
    }
  }
  for (let span = 2; span <= n; span *= 2) {
    const angle = -2 * Math.PI / span;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    for (let start = 0; start < n; start += span) {
      let wr = 1, wi = 0;
      for (let i = start; i < start + span / 2; i++) {
        const j = i + span / 2;
        const re = wr * real[j] - wi * imag[j], im = wr * imag[j] + wi * real[j];
        real[j] = real[i] - re;
        imag[j] = imag[i] - im;
        real[i] += re;
        imag[i] += im;
        [wr, wi] = [wr * cos - wi * sin, wr * sin + wi * cos];
      }
    }
  }
}
