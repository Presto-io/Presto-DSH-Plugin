export function renderAt({ ctx, width, height, frameIndex, seconds }) {
  ctx.fillStyle = '#101627';
  ctx.fillRect(0, 0, width, height);
  const x = width * (0.5 + 0.3 * Math.sin(seconds * 2.1));
  const y = height * (0.5 + 0.2 * Math.cos(seconds * 3));
  for (let ring = 10; ring >= 1; ring--) {
    ctx.fillStyle = ring % 2 ? '#25627f' : '#69ddd5';
    ctx.beginPath();
    ctx.arc(x, y, height * (0.023 * ring), 0, 2 * Math.PI);
    ctx.fill();
  }
  for (let bit = 0; bit < 8; bit++) {
    ctx.fillStyle = frameIndex & (1 << bit) ? '#ffffff' : '#000000';
    ctx.fillRect(32 * bit, 0, 32, 32);
  }
}
