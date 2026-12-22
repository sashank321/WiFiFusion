import { useEffect, useRef } from 'react';

const colors = ['#3b56a3', '#895d91'];

function paint(canvas, links, duration) {
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const scale = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  const left = 39, right = width - 19, top = 20, bottom = height - 30;
  const points = links.flatMap(link => link.points);
  const end = points.length ? Math.max(5, Math.ceil(Math.max(duration ?? 0, ...points.map(p => p.time)) / 5) * 5) : 10;
  const start = Math.max(0, end - 40);
  const highest = Math.max(10, Math.ceil(Math.max(0, ...points.map(p => p.rate)) / 10) * 10);
  const x = t => left + (right - left) * (t - start) / (end - start);
  const y = r => bottom - (bottom - top) * r / highest;
  ctx.font = '11px system-ui';
  ctx.fillStyle = '#55576a';
  ctx.strokeStyle = '#dcdde8';
  ctx.textAlign = 'right';
  for (let i = 0; i <= 4; i++) {
    const value = i * highest / 4;
    ctx.beginPath();
    ctx.moveTo(left, y(value));
    ctx.lineTo(right, y(value));
    ctx.stroke();
    ctx.fillText(Number(value.toFixed(1)).toString(), left - 7, y(value) + 4);
  }
  ctx.textAlign = 'center';
  for (let i = 0; i <= 4; i++) {
    const t = start + i * (end - start) / 4;
    ctx.fillText(`${Number(t.toFixed(1))}s`, x(t), bottom + 19);
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top - 6, right - left, bottom - top + 12);
  ctx.clip();
  links.forEach((link, i) => {
    const path = link.points;
    if (!path.length) return;
    ctx.strokeStyle = colors[i];
    ctx.fillStyle = colors[i];
    ctx.lineWidth = i ? 2.3 : 3;
    ctx.setLineDash(i ? [6, 4] : []);
    ctx.lineJoin = 'round';
    ctx.beginPath();
    path.forEach((point, index) => index ? ctx.lineTo(x(point.time), y(point.rate)) : ctx.moveTo(x(point.time), y(point.rate)));
    ctx.stroke();
    const last = path.at(-1);
    ctx.beginPath();
    ctx.arc(x(last.time), y(last.rate), 3, 0, 2 * Math.PI);
    ctx.fill();
  });
  ctx.restore();
}

export default function TransferChart({ links, result }) {
  const canvas = useRef(null);
  const hasSamples = links.some(link => link.points.length);
  useEffect(() => {
    const element = canvas.current;
    const render = () => paint(element, links, result?.transferSeconds);
    render();
    const observer = new ResizeObserver(render);
    observer.observe(element);
    return () => observer.disconnect();
  }, [links, result]);
  return <div className="chart-wrap">
    <canvas ref={canvas} id="chart" role="img" aria-label="Throughput over time in Mbps. Per-link values are listed below." />
    <div id="chart-empty" className="chart-empty" hidden={hasSamples}>
      {result ? 'This transfer finished between samples.' : 'Live throughput appears when a download starts.'}
    </div>
  </div>;
}
