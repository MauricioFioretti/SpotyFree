// Ecualizador gráfico de diez bandas. Es opcional: apagado, el audio no pasa por acá.

export const EQ_BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]; // Hz

export const EQ_PRESETS = [
  { id: 'flat', name: 'Plano', gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { id: 'bass', name: 'Más graves', gains: [6, 5, 4, 2, 0, 0, 0, 0, 0, 0] },
  { id: 'less-bass', name: 'Menos graves', gains: [-7, -6, -4, -2, 0, 0, 0, 0, 0, 0] },
  { id: 'treble', name: 'Más agudos', gains: [0, 0, 0, 0, 0, 0, 1, 3, 4, 5] },
  { id: 'less-treble', name: 'Menos agudos', gains: [0, 0, 0, 0, 0, 0, -1, -3, -5, -6] },
  { id: 'vocal', name: 'Voces', gains: [-3, -2, -1, 1, 3, 4, 3, 2, 0, -1] },
  { id: 'speech', name: 'Voz hablada', gains: [-8, -6, -3, 0, 2, 4, 4, 3, 0, -3] },
  { id: 'rock', name: 'Rock', gains: [4, 3, 2, 0, -1, -1, 1, 3, 4, 4] },
  { id: 'pop', name: 'Pop', gains: [-1, 1, 2, 3, 3, 2, 0, 1, 2, 2] },
  { id: 'electronic', name: 'Electrónica', gains: [5, 5, 3, 0, -2, 0, 1, 2, 4, 5] },
  { id: 'hiphop', name: 'Hip hop', gains: [6, 5, 3, 2, -1, -1, 1, 1, 2, 3] },
  { id: 'jazz', name: 'Jazz', gains: [3, 2, 1, 2, -1, -1, 0, 1, 2, 3] },
  { id: 'classical', name: 'Clásica', gains: [3, 2, 1, 0, 0, 0, -1, 1, 2, 3] },
  { id: 'acoustic', name: 'Acústica', gains: [3, 3, 2, 1, 1, 1, 2, 2, 2, 1] },
  { id: 'night', name: 'Volumen bajo', gains: [6, 4, 2, 0, -1, -1, 0, 2, 4, 5] },
];

const MAX_GAIN = 12;
const Q = Math.SQRT2; // una octava por banda
const SMOOTHING = 0.02; // segundos; evita chasquidos al mover los controles

const toLinear = (decibels) => 10 ** (decibels / 20);

const normalize = (gains) =>
  EQ_BANDS.map((_, band) => Math.max(-MAX_GAIN, Math.min(MAX_GAIN, Number(gains?.[band]) || 0)));

// Respuesta en dB de un filtro 'peaking', con las fórmulas de la especificación de Web Audio.
function filterResponse(frequency, center, gain, sampleRate) {
  const amplitude = 10 ** (gain / 40);
  const w0 = (2 * Math.PI * center) / sampleRate;
  const alpha = Math.sin(w0) / (2 * Q);
  const w = (2 * Math.PI * frequency) / sampleRate;
  const power = (c0, c1, c2) =>
    c0 * c0 + c1 * c1 + c2 * c2 + 2 * (c0 * c1 + c1 * c2) * Math.cos(w) + 2 * c0 * c2 * Math.cos(2 * w);
  const middle = -2 * Math.cos(w0);
  return 10 * Math.log10(
    power(1 + alpha * amplitude, middle, 1 - alpha * amplitude) /
    power(1 + alpha / amplitude, middle, 1 - alpha / amplitude));
}

// Mayor realce de la curva completa. Las bandas vecinas se suman, así que puede superar al del control más alto.
export function peakBoost(gains, sampleRate = 48000) {
  const curve = normalize(gains);
  let peak = 0;
  for (let frequency = 20; frequency <= 20000; frequency *= 2 ** (1 / 12)) {
    const total = curve.reduce((sum, gain, band) => (
      gain ? sum + filterResponse(frequency, EQ_BANDS[band], gain, sampleRate) : sum), 0);
    peak = Math.max(peak, total);
  }
  return peak;
}

export class Equalizer {
  #context = new AudioContext({ latencyHint: 'playback' });
  #preamp = this.#context.createGain();
  #filters;

  constructor(gains) {
    const curve = normalize(gains);
    this.#preamp.gain.value = toLinear(-peakBoost(curve, this.#context.sampleRate));
    this.#filters = EQ_BANDS.map((frequency, band) =>
      new BiquadFilterNode(this.#context, { type: 'peaking', frequency, Q, gain: curve[band] }));
    [this.#preamp, ...this.#filters, this.#context.destination].reduce((from, to) => from.connect(to));
  }

  get running() {
    return this.#context.state === 'running';
  }

  // El elemento queda atado a este contexto para siempre: no hay forma de devolverlo al camino directo.
  connect(element) {
    const node = this.#context.createMediaElementSource(element);
    node.connect(this.#preamp);
    return node;
  }

  setGains(gains) {
    const curve = normalize(gains);
    const now = this.#context.currentTime;
    this.#filters.forEach((filter, band) => filter.gain.setTargetAtTime(curve[band], now, SMOOTHING));
    this.#preamp.gain.setTargetAtTime(toLinear(-peakBoost(curve, this.#context.sampleRate)), now, SMOOTHING);
  }

  // El navegador crea el contexto suspendido si todavía no hubo un toque del usuario.
  resume() {
    if (!this.running) this.#context.resume().catch(() => {});
  }

  close() {
    this.#context.close().catch(() => {});
  }
}
