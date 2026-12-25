import { startOrbit } from './orbit.js';

const $ = selector => document.querySelector(selector);
const canvas = $('#orbit');
const recolor = startOrbit(canvas);

function xhr() {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('GET', 'planets.json?via=xhr');
    request.responseType = 'json';
    request.onload = () => resolve(request.status === 200 && request.response?.[0]?.period === 88);
    request.onerror = reject;
    request.send();
  });
}

function worker() {
  return new Promise((resolve, reject) => {
    const task = new Worker('worker.js');
    task.onmessage = ({ data }) => { task.terminate(); resolve(data === 678); };
    task.onerror = () => { task.terminate(); reject(); };
    task.postMessage([88, 225, 365]);
  });
}

function frame() {
  return new Promise(resolve => {
    const child = document.createElement('iframe');
    child.hidden = true;
    child.title = '消息测试';
    function finish(ok) {
      clearTimeout(timer);
      removeEventListener('message', receive);
      child.remove();
      resolve(ok);
    }
    function receive(event) {
      if (event.origin === location.origin && event.source === child.contentWindow) {
        finish(event.data === 'frame-ready');
      }
    }
    const timer = setTimeout(() => finish(false), 4000);
    addEventListener('message', receive);
    child.src = 'frame.html';
    document.body.append(child);
  });
}

const tests = [
  ['ES 模块', () => typeof startOrbit === 'function'],
  ['CSS 和 SVG', async () => {
    await $('#mark').decode();
    return getComputedStyle(document.documentElement).getPropertyValue('--lab-ready').trim() === '1';
  }],
  ['Canvas 绘制', () => canvas.getContext('2d').getImageData(0, 0, 1, 1).data[3] === 255],
  ['本地存储', () => {
    const key = 'preview-check-' + Date.now();
    localStorage.setItem(key, 'ok');
    const result = localStorage.getItem(key);
    localStorage.removeItem(key);
    return result === 'ok';
  }],
  ['Fetch 请求', async () => {
    const res = await fetch('planets.json?via=fetch');
    return res.ok && (await res.json()).length === 3;
  }],
  ['XMLHttpRequest', xhr],
  ['Web Worker', worker],
  ['iframe 通信', frame]
];

async function check() {
  $('#again').disabled = true;
  $('#checks').replaceChildren();
  $('#score').value = '检测中';
  let passed = 0;
  await Promise.all(tests.map(async ([name, test]) => {
    const item = document.createElement('li');
    item.textContent = name;
    $('#checks').append(item);
    let ok = false;
    let timeout;
    try {
      ok = await Promise.race([test(), new Promise(resolve => {
        timeout = setTimeout(() => resolve(false), 5000);
      })]);
    } catch (error) { console.warn(name, error); }
    clearTimeout(timeout);
    if (ok) passed++;
    item.className = ok ? 'pass' : 'fail';
    item.setAttribute('aria-label', name + (ok ? '通过' : '失败'));
    if (!ok) item.append(' · 失败');
  }));
  $('#score').value = passed + ' / ' + tests.length;
  $('#score').toggleAttribute('data-failed', passed !== tests.length);
  $('#again').disabled = false;
}
$('#again').onclick = check;
check();

const storageKey = 'preview-lab-planet';
function showSaved({ name, color }) {
  if (![...$('#color').options].some(option => option.value === color)) return;
  $('#name').value = name;
  $('#color').value = color;
  $('#saved').textContent = '已保存「' + name + '」';
  recolor(color);
}
try {
  const saved = localStorage.getItem(storageKey);
  if (saved) showSaved(JSON.parse(saved));
} catch { $('#saved').textContent = '当前浏览器限制了本地存储。'; }
$('#form').onsubmit = event => {
  event.preventDefault();
  $('#question').textContent = '将行星命名为「' + $('#name').value + '」并应用所选颜色？';
  $('#confirm').returnValue = '';
  $('#confirm').showModal();
};
$('#confirm').onclose = () => {
  if ($('#confirm').returnValue !== 'ok') return;
  const data = Object.fromEntries(new FormData($('#form')));
  try {
    localStorage.setItem(storageKey, JSON.stringify(data));
    showSaved(data);
  } catch { $('#saved').textContent = '保存失败，请检查浏览器的存储权限。'; }
};
