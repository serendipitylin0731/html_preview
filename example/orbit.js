// A time-based canvas animation that stays sharp when the editor split is resized.
export function startOrbit(canvas) {
  const ctx = canvas.getContext('2d');
  const speed = document.querySelector('#speed');
  const toggle = document.querySelector('#toggle');
  let running = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let tint = '#ff9661';
  let time = 0;
  let last = 0;
  let width, height;

  function disc(x, y, radius, fill) {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, 2 * Math.PI);
    ctx.fill();
  }

  function render() {
    const x = width * (width < 380 ? .82 : .74);
    const y = height / 2;
    const r = Math.min(height * .24, width * .095);
    const bg = ctx.createRadialGradient(x, y, 0, x, y, width * .64);
    bg.addColorStop(0, '#394b7e');
    bg.addColorStop(.7, '#172442');
    bg.addColorStop(1, '#111a32');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);
    for (let n = 1; n <= 110; n++) {
      disc(((n * 127) % 353) * width / 353, ((n * n * 97) % 431) * height / 431,
        n % 7 ? .65 : 1.15, n % 5 ? '#d1e3ff73' : '#ffffffde');
    }

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(-.36);
    const tracks = [1.85, 2.82, 3.9];
    for (const distance of tracks) {
      ctx.strokeStyle = '#d6e2ff49';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.ellipse(0, 0, r * distance, r * distance * .55, 0, 0, 2 * Math.PI);
      ctx.stroke();
    }
    const halo = ctx.createRadialGradient(0, 0, r, 0, 0, r * 1.62);
    halo.addColorStop(0, tint + '38');
    halo.addColorStop(1, tint + '00');
    disc(0, 0, r * 1.62, halo);
    const color = ctx.createLinearGradient(-r * .7, -r, r * .5, r);
    color.addColorStop(0, '#fff2bd');
    color.addColorStop(.4, tint);
    color.addColorStop(1, '#9d4768');
    disc(0, 0, r, color);
    ctx.save();
    ctx.clip();
    ctx.lineCap = 'round';
    ctx.lineWidth = r * .16;
    for (let i = 0; i < 7; i++) {
      ctx.strokeStyle = i % 2 ? '#fffbc531' : '#ffe8be25';
      ctx.beginPath();
      const start = (i * .89 + time * .05) % 2.8 - 1.5;
      ctx.moveTo(start * r, r * (i - 3) * .28);
      ctx.lineTo((start + .78) * r, r * (i - 3) * .28);
      ctx.stroke();
    }
    ctx.restore();
    ctx.strokeStyle = '#ffeedcbb';
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.ellipse(0, 0, r * 1.62, r * .28, 0, -.95, Math.PI + .95);
    ctx.stroke();

    tracks.forEach((distance, i) => {
      const a = [2.6, .52, 3.86][i] + time * [.63, .4, .24][i];
      const u = r * distance * Math.cos(a);
      const v = r * distance * .55 * Math.sin(a);
      const size = r * [.11, .16, .08][i];
      disc(u, v, size * 1.8, '#d1e8ff18');
      disc(u, v, size, ['#97e1dc', '#ffda88', '#a2aeff'][i]);
    });
    ctx.restore();
  }

  function tick(now) {
    time += Math.min(50, now - last) * Number(speed.value) / 1000;
    last = now;
    render();
    if (running) animation = requestAnimationFrame(tick);
  }

  let animation;
  function update() {
    toggle.querySelector('span').textContent = running ? '暂停' : '播放';
    document.querySelector('#symbol').setAttribute('d', running
      ? 'M3 2h3.5v12H3zM9.5 2H13v12H9.5z' : 'M4 1.5L14 8 4 14.5z');
    if (running) {
      last = performance.now();
      animation = requestAnimationFrame(tick);
    } else {
      cancelAnimationFrame(animation);
    }
  }
  toggle.addEventListener('click', () => { running = !running; update(); });
  speed.addEventListener('input', () => document.querySelector('#rate').value = speed.value + '×');
  const resize = () => {
    const ratio = window.devicePixelRatio || 1;
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    render();
  };
  new ResizeObserver(resize).observe(canvas);
  resize();
  update();
  return color => { tint = color; render(); };
}
