/**
 * 本地网页界面：**拖拽放图 + 聊天**（主人 2026-11-16 要求："最起码弄一个可以放置图片、文件、聊天的窗口"）。
 *
 * 为什么要有它：命令行那个窗口能干活，但**放图片要靠手打路径**，对做图的人来说太别扭。
 * 这个界面做的事很简单：把拖进来的文件落到本机一个目录，**把绝对路径塞进消息里**，
 * 然后调同一套 Agent（`askAgent`）。图片地址回来就自动显示成图。
 *
 * 只监听 127.0.0.1（本机），不对外网开放。
 */
import http from 'node:http'
import path from 'node:path'
import os from 'node:os'
import { mkdir, writeFile } from 'node:fs/promises'
import { mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { askAgent, type AgentMessage } from './agent.ts'
import { lessonsHome } from './lessons.ts'
import type { GatewayConfig } from './gateway.ts'

export interface WebUiOptions {
  port?: number
  /** 自动打开浏览器，默认开 */
  open?: boolean
}

const PAGE = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>辰数改图</title>
<style>
  /* 【2026-11-28 主人要求】外观改成「桌面上一个小窗口」的样子，不是网页。
     左边一栏（会话 / 模型 / 提示），右边聊天区，顶部一条窄标题栏。 */
  /* 【2026-11-30 审美整改】原来 8 档字号 / 8 档圆角 / 42 个硬编码颜色 / 5 处对比度不及格。
     现在全部走 token：4 档字号、3 档圆角、4px 栅格间距、颜色只在这里定义。
     改色只改这一块，别在下面写死颜色。审计脚本：node ui-audit.mjs <本文件> --base-bg=#0f1115 */
  :root { color-scheme: light;
    /* 【2026-12-01】改为「便当格 · 浅色」：白底 + 冷灰阶表面，卡片靠极淡底色与 1px 描边分层。
       四档文字已按最暗表面重新求解：13.98 / 8.21 / 5.90 / 4.64（全部达标，相邻 ≥1.27 倍）。
       强调色用 #007bac：白字 4.74，悬停 6.10，按下 7.93 —— 三态单调上升。
       改色只改这一块，别在下面写死颜色。审计：node ui-audit.mjs <本文件> --base-bg=#ffffff */
    /* 底色（bg 为纯白，卡片才显轻） */
    --bg:#ffffff; --panel:#f8fafd; --panel2:#f1f5f9; --panel3:#e9eff5;
    /* 分隔线（只两档：结构 / 弱分隔） */
    --line:#e2e8f0; --line-soft:#eef2f7;
    /* 文字灰阶（说明文字必须 ≥4.5） */
    --text:#1d2125; --text2:#42464b; --text3:#575b61; --text4:#666b72;
    /* 主色：白字 4.74:1，悬停/按下递增 */
    --accent:#007bac; --accent-hover:#006993; --accent-soft:#e2f0f8; --on-accent:#ffffff;
    /* 语义色（浅底上用深色文字，小面积点缀） */
    --ok:#287c42; --danger-bg:#fdecec; --danger-line:#f3c9c9; --danger-text:#a32626;
    /* 字号（4 档） */
    --fs-label:12px; --fs-sub:13px; --fs-body:14px; --fs-display:20px;
    /* 圆角（3 档 + 全圆） */
    --r-sm:4px; --r-md:8px; --r-lg:12px; --r-pill:999px;
    /* 间距（4px 栅格） */
    --sp1:4px; --sp2:8px; --sp3:12px; --sp4:16px; --sp5:24px; }
  * { box-sizing: border-box; }
  html, body { height:100%; }
  body { margin:0; font:var(--fs-body)/1.6 "Microsoft YaHei",system-ui,sans-serif;
    background:var(--bg); color:var(--text); display:flex; flex-direction:column; overflow:hidden; }
  /* 【2026-12-01】浅色下原来的 outline 是 2px 深色环 + 1px 偏移，会压到上方标签，
     看起来像「描边错位」。按钮/链接保留 outline；表单控件改用边框 + 柔光内环。 */
  :focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
  select:focus-visible, #models select:focus-visible, textarea:focus-visible, input:focus-visible {
    outline:none; border-color:var(--accent);
    box-shadow:0 0 0 3px color-mix(in oklab, var(--accent) 16%, transparent);
  }

  /* —— 顶部标题栏 —— */
  #titlebar { height:40px; flex:0 0 40px; display:flex; align-items:center; gap:var(--sp2);
    padding:0 var(--sp3); background:var(--panel); border-bottom:1px solid var(--line); user-select:none; }
  /* 原来是个紫蓝渐变方块 —— 那是「AI 模板长相」的典型特征，换成纯色 */
  #titlebar .logo { width:16px; height:16px; border-radius:var(--r-sm);
    background:var(--accent); flex:0 0 auto; }
  #titlebar b { font-size:var(--fs-sub); font-weight:600; letter-spacing:.2px; }
  #titlebar .sep { width:1px; height:14px; background:var(--line); }
  #titlebar #tbstatus { font-size:var(--fs-label); color:var(--text3); }
  #titlebar .grow { flex:1; }
  #titlebar .pdot { width:7px; height:7px; border-radius:var(--r-pill); background:var(--ok); flex:0 0 auto; }

  /* —— 主体：左右两栏 —— */
  #app { flex:1; display:flex; min-height:0; }

  /* —— 左栏 —— */
  #sidebar { width:264px; flex:0 0 264px; background:var(--panel); border-right:1px solid var(--line);
    display:flex; flex-direction:column; min-height:0; padding:var(--sp3); gap:var(--sp3); }
  #sidebar .sec { font-size:var(--fs-label); letter-spacing:.6px; color:var(--text3); text-transform:uppercase;
    margin:var(--sp1) 0 0 var(--sp1); }
  #newchat { width:100%; padding:var(--sp2) var(--sp3); border:1px solid var(--line); background:var(--panel2);
    color:var(--text2); border-radius:var(--r-md); cursor:pointer; font:inherit; font-size:var(--fs-sub); text-align:left; }
  #newchat:hover { border-color:var(--accent); background:var(--accent-soft); color:var(--text); }

  /* 模型设置：竖排，窄栏里每一行都是「标题 + 下拉」 */
  #models { display:flex; flex-direction:column; gap:var(--sp2); }
  #models .row { display:flex; flex-direction:column; gap:6px; }
  #models .row > b { color:var(--text2); font-weight:500; font-size:var(--fs-label); }
  #models select { width:100%; background:var(--panel2); color:var(--text);
    border:1px solid var(--line); border-radius:var(--r-md); padding:var(--sp1) var(--sp2);
    font:inherit; font-size:var(--fs-sub); }
  #models select:hover { border-color:var(--accent); }
  #models .hint { font-size:var(--fs-label); line-height:1.5; color:var(--text3); }
  #models .hint b { color:var(--text2); font-weight:500; }

  /* 用法：一次性说明，默认收起 —— 它原来占了左栏下半屏，把高频的模型设置挤没了 */
  .usage { border-top:1px solid var(--line-soft); padding-top:var(--sp3); margin-top:auto; }
  .usage > summary { cursor:pointer; font-size:var(--fs-label); color:var(--text3); list-style:none;
    letter-spacing:.6px; text-transform:uppercase; padding:var(--sp1) 0; }
  .usage > summary::-webkit-details-marker { display:none; }
  .usage > summary::before { content:"▸ "; color:var(--text3); }
  .usage[open] > summary::before { content:"▾ "; }
  .usage > summary:hover { color:var(--text2); }

  .tips { font-size:var(--fs-sub); line-height:1.7; color:var(--text3); padding-top:var(--sp2); }
  .tips .k { color:var(--text2); }
  .tips code { color:var(--text2); background:var(--panel2); padding:1px var(--sp1); border-radius:var(--r-sm);
    font-size:var(--fs-label); word-break:break-all; }
  .tips p { margin:0 0 var(--sp2); }

  /* —— 右栏（聊天） —— */
  #main { flex:1; display:flex; flex-direction:column; min-width:0; background:var(--bg); }
  #chatwrap { position:relative; flex:1; display:flex; min-height:0; }
  /* 单列限宽：窗口变宽时行长不超过 ~760px，读起来不来回扫 */
  #chat { flex:1; overflow-y:auto; padding:var(--sp5) max(var(--sp4), calc((100% - 760px) / 2)) var(--sp3); }
  #chat::-webkit-scrollbar, #log::-webkit-scrollbar, #files::-webkit-scrollbar { width:8px; }
  #chat::-webkit-scrollbar-thumb, #log::-webkit-scrollbar-thumb { background:var(--line); border-radius:var(--r-sm); }

  /* —— 空态：第一次进来右边是一大片纯黑，用户不知道该干什么 —— */
  #empty { position:absolute; inset:0; display:none; flex-direction:column; align-items:center;
    justify-content:center; gap:var(--sp4); padding:var(--sp5); pointer-events:none; }
  #chat:empty ~ #empty { display:flex; }
  #empty .lead { font-size:var(--fs-body); color:var(--text2); }
  #empty ol { margin:0; padding:0; list-style:none; display:flex; flex-direction:column; gap:var(--sp2); }
  #empty li { display:flex; align-items:flex-start; gap:var(--sp3); padding:var(--sp3) var(--sp4);
    border:1px solid var(--line-soft); border-radius:var(--r-md); background:var(--panel);
    font-size:var(--fs-sub); color:var(--text3); max-width:420px; }
  #empty li b { color:var(--text); font-weight:600; }
  #empty .n { flex:0 0 20px; height:20px; border-radius:var(--r-pill); background:var(--panel3);
    color:var(--text2); font-size:var(--fs-label); display:flex; align-items:center; justify-content:center; }
  #empty .eg { font-size:var(--fs-label); color:var(--text3); }
  #empty li .eg { color:var(--text2); background:var(--panel2); padding:1px var(--sp1);
    border-radius:var(--r-sm); font-size:var(--fs-label); }

  .msg { max-width:min(620px,88%); width:fit-content; margin:0 0 var(--sp3); padding:var(--sp3) var(--sp4);
    border-radius:var(--r-lg); white-space:pre-wrap; word-break:break-word; font-size:var(--fs-body); }
  .me { background:var(--accent); color:var(--on-accent); margin-left:auto; border-bottom-right-radius:var(--r-sm); }
  .ai { background:var(--panel2); border:1px solid var(--line); border-bottom-left-radius:var(--r-sm); }
  /* 聊天里的图限高，点一下放大 */
  .ai img { max-width:100%; max-height:340px; width:auto; border-radius:var(--r-md); margin-top:var(--sp2); display:block; cursor:zoom-in; }
  .me img { max-height:120px; width:auto; border-radius:var(--r-sm); margin:var(--sp2) var(--sp2) 0 0; display:inline-block; cursor:zoom-in; }
  .sys { color:var(--text3); font-size:var(--fs-sub); white-space:pre-wrap; }
  button.retry { margin-top:var(--sp2); padding:var(--sp1) var(--sp3); border:1px solid var(--line);
    background:var(--panel2); color:var(--text2); border-radius:var(--r-md); cursor:pointer;
    font:inherit; font-size:var(--fs-label); }
  button.retry:hover { border-color:var(--accent); color:var(--text); }

  /* —— 底部输入区 —— */
  /* 输入区与消息同列，点哪儿在哪儿 */
  #bottom { border-top:1px solid var(--line); background:var(--bg); padding:var(--sp3) max(var(--sp4), calc((100% - 760px) / 2)); }
  #files { display:flex; flex-wrap:wrap; gap:var(--sp2); margin-bottom:var(--sp2); max-height:130px; overflow-y:auto; }
  .file { display:flex; align-items:center; gap:var(--sp2); background:var(--panel2); border:1px solid var(--line);
    border-radius:var(--r-md); padding:var(--sp1) var(--sp2); font-size:var(--fs-label); max-width:100%; }
  .file img { width:34px; height:34px; object-fit:cover; border-radius:var(--r-sm); }
  .file code { color:var(--text2); max-width:260px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .file button { border:0; background:var(--panel3); color:var(--text2); border-radius:var(--r-sm);
    cursor:pointer; padding:2px var(--sp1); }
  .file button:hover { background:var(--line); color:var(--text); }
  #row { display:flex; gap:var(--sp2); align-items:flex-end; }
  textarea { flex:1; resize:none; height:48px; min-height:48px; max-height:48px; overflow-y:auto;
    padding:var(--sp3); border-radius:var(--r-md); border:1px solid var(--line); background:var(--bg);
    color:var(--text); font:inherit; font-size:var(--fs-body); line-height:1.6; }
  textarea:focus { outline:none; border-color:var(--accent);
    box-shadow:0 0 0 3px color-mix(in oklab, var(--accent) 16%, transparent); }
  textarea::placeholder { color:var(--text3); }
  button.send { padding:0 var(--sp4); height:48px; border:0; border-radius:var(--r-md);
    background:var(--accent); color:var(--on-accent); cursor:pointer; font:inherit; font-size:var(--fs-sub); font-weight:600; }
  button.send:hover:not(:disabled) { background:var(--accent-hover); }
  button.send:disabled { background:var(--panel3); color:var(--text4); cursor:default; }
  button.pick { height:48px; padding:0 var(--sp3); border:1px solid var(--line); background:var(--panel2);
    color:var(--text2); border-radius:var(--r-md); cursor:pointer; font:inherit;
    font-size:var(--fs-sub); white-space:nowrap; }
  button.pick:hover { border-color:var(--accent); color:var(--text); background:var(--panel3); }
  button.pick:focus-visible, button.send:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }

  /* —— 运行日志：给开发看的，默认收起；出错时才由 JS 展开 —— */
  #logwrap { margin-bottom:var(--sp1); }
  #logwrap > summary { cursor:pointer; font-size:var(--fs-label); color:var(--text3); list-style:none; }
  #logwrap > summary::-webkit-details-marker { display:none; }
  #logwrap > summary::before { content:"▸ "; }
  #logwrap[open] > summary::before { content:"▾ "; }
  #logwrap > summary:hover { color:var(--text2); }
  #log { color:var(--text3); font-size:var(--fs-label); max-height:70px; overflow-y:auto;
    margin-top:var(--sp1); white-space:pre-wrap; }
  #fstatus { font-size:var(--fs-label); color:var(--text3); margin-bottom:var(--sp2); }
  #fstatus:empty { display:none; }

  /* —— 浮层 —— */
  #offline { padding:var(--sp2) var(--sp4); background:var(--danger-bg); color:var(--danger-text);
    font-size:var(--fs-sub); border-bottom:1px solid var(--danger-line); }
  #drop { position:fixed; inset:0; background:var(--accent-soft); border:3px dashed var(--accent);
    display:none; align-items:center; justify-content:center; font-size:var(--fs-display); z-index:50; color:var(--text); }
  #drop.on { display:flex; }
  #zoom { position:fixed; inset:0; background:rgba(0,0,0,.92); display:none;
    align-items:center; justify-content:center; z-index:99; cursor:zoom-out; }
  #zoom.on { display:flex; }
  #zoom img { max-width:96vw; max-height:96vh; }
</style></head>
<body>
<div id="titlebar">
  <span class="logo"></span><b>辰数改图</b>
  <span class="sep"></span><span id="tbstatus">爆款复刻 · 本地运行</span>
  <span class="grow"></span><span class="pdot" title="本地服务运行中"></span>
</div>
<div id="offline" style="display:none"></div>
<div id="app">
  <aside id="sidebar">
    <button id="newchat" title="开始一段新对话（上一段还留在磁盘上）">＋ 新对话</button>

    <div class="sec">模型</div>
    <div id="models">
      <div class="row"><b>对话模型</b><select id="m-agent"></select></div>
      <div class="row"><b>生图模型</b><select id="m-image"></select></div>
      <div class="row"><b>视觉模型</b><select id="m-vision"></select></div>
      <div class="hint">改完自动保存 · 对话模型<b>必须支持工具调用</b></div>
    </div>

    <details class="usage">
      <summary>用法</summary>
      <div class="tips">
        <p>把图片<b>拖进窗口</b>，或点 <code>＋ 选择文件</code>。</p>
        <p>第一张放<b>你的商品图</b>，后面放<b>同行参考图</b>。</p>
        <p>然后说一句要做什么。</p>
        <p><code>按参考图复刻，输出到 D:/出图</code></p>
      </div>
    </details>
  </aside>

  <main id="main">
    <div id="chatwrap">
      <div id="chat"></div>
      <div id="empty">
        <div class="lead">把商品图和参考图放进来，说一句要做什么</div>
        <ol>
          <li><span class="n">1</span><span>拖入 <b>你的商品图</b>（第一张）</span></li>
          <li><span class="n">2</span><span>拖入 <b>同行的参考图</b>（可多张）</span></li>
          <li><span class="n">3</span><span>说一句，例如 <span class="eg">按参考图复刻，输出到 D:/出图</span></span></li>
        </ol>
        <div class="eg">也可以点左下「＋ 选择文件」，或截图后 Ctrl+V 粘贴</div>
      </div>
    </div>
    <div id="bottom">
      <div id="files"></div>
      <div id="fstatus"></div>
      <details id="logwrap"><summary>运行日志</summary><div id="log"></div></details>
      <div id="row">
        <button id="pick" class="pick">＋ 选择文件</button>
        <input type="file" id="picker" multiple hidden>
        <textarea id="input" placeholder="说你要做什么，例如：把这两个商品按第一张的版式复刻一下，输出到 D:/出图"></textarea>
        <button class="send" id="send">发送</button>
      </div>
    </div>
  </main>
</div>
<div id="drop">松手就上传</div>
<div id="zoom"><img id="zoomimg" src="" alt=""></div>
<script>
const chat = document.getElementById('chat'), input = document.getElementById('input'),
      sendBtn = document.getElementById('send'), filesBox = document.getElementById('files'),
      logBox = document.getElementById('log'), drop = document.getElementById('drop');
let attached = [], history = [], busy = false;
// 【2026-11-18 主人选的 A 方案】会话 ID 存在浏览器 localStorage（就几十字节，不占缓存）；
// 真正的对话历史落盘在 ~/.chenshu-image/sessions/ —— 关掉页面再打开自动接上上次。
const SID_KEY = 'chenshu-session-id';
function newSid() { return Math.random().toString(36).slice(2); }
let sid = newSid();
try {
  // 【2026-11-18】支持 ?sid=xxx 直接进指定会话（分享给别人 / 恢复某一段时用）
  const fromUrl = new URL(location.href).searchParams.get('sid');
  const saved = localStorage.getItem(SID_KEY);
  sid = fromUrl || saved || sid;
  localStorage.setItem(SID_KEY, sid);
} catch (e) {}

// 打开页面时把上次的对话贴回来（只贴最近 6 条，免得页面太长；模型那边记得的是全部）
function restoreHistory() {
  fetch('/history?sid=' + encodeURIComponent(sid)).then((r) => r.json()).then((j) => {
    const msgs = j.messages || [];
    if (!msgs.length) return;
    const tail = msgs.slice(-6);
    if (tail.length < msgs.length) bubble('sys', '（接上上次的对话；更早的 ' + (msgs.length - tail.length) + ' 条没贴出来，但我还记得）');
    // 【2026-11-18 主人要求】贴回来的不只是文字，**图也要看得见**
    function looksImage(x) {
      const t = String(x).toLowerCase();
      return t.endsWith('.png') || t.endsWith('.jpg') || t.endsWith('.jpeg') || t.endsWith('.webp') || t.endsWith('.gif');
    }
    for (const m of tail) {
      const text = typeof m.content === 'string' ? m.content : '(非文本内容)';
      const b = bubble(m.role === 'user' ? 'me' : 'ai', text);
      for (const word of String(text).split(' ')) {
        if (word.indexOf('http') === 0 && looksImage(word)) {
          const im = document.createElement('img'); im.src = word; b.appendChild(im);
        }
      }
      if (m.role === 'user') {
        const paths = [];
        for (const rawLine of String(text).split(String.fromCharCode(10))) {
          const p = rawLine.startsWith('- ') ? rawLine.slice(2).trim() : '';
          if (p && looksImage(p) && p.indexOf(':') === 1) {
            paths.push(p);
            const im = document.createElement('img');
            im.src = '/file?p=' + encodeURIComponent(p);
            im.title = p;
            b.appendChild(im);
          }
        }
        // 【2026-11-18 主人要求】"失败了不用重新放图和指令" —— 刷新页面后也要能一键重跑：
        // 点这个按钮 = 把那条消息带的图重新挂回输入框 + 把指令填回去，再点发送即可。
        if (paths.length) {
          const again = document.createElement('button');
          again.className = 'retry';
          again.textContent = '用这条重发（含 ' + paths.length + ' 张图）';
          again.onclick = () => {
            if (busy) return;
            attached = paths.map((p) => ({
              path: p,
              url: '/file?p=' + encodeURIComponent(p),
              name: p.split(String.fromCharCode(92)).pop(),
            }));
            renderFiles();
            input.value = String(text).split('[附件')[0].trim();
            status('已把 ' + paths.length + ' 张图和指令放回输入框 —— 点「发送」就重跑', false);
          };
          b.appendChild(document.createElement('br'));
          b.appendChild(again);
        }
      }
    }
  }).catch(() => {});
}
restoreHistory();
const newChatBtn = document.getElementById('newchat');
if (newChatBtn) newChatBtn.onclick = () => {
  sid = newSid();
  try { localStorage.setItem(SID_KEY, sid); } catch (e) {}
  chat.innerHTML = ''; history = []; logBox.textContent = '';
  bubble('sys', '新对话已开始（上一段还留在磁盘上）。');
};

function bubble(cls, text) { const d = document.createElement('div'); d.className = 'msg ' + cls; d.textContent = text; chat.appendChild(d); chat.scrollTop = chat.scrollHeight; return d; }
function log(t) {
  logBox.textContent += t + '\\n';
  logBox.scrollTop = logBox.scrollHeight;
  // 【2026-11-30 审美整改】日志默认收起（它是给开发看的），但出错时自动展开，
  // 免得"报错了却看不见"。判据用中文关键词，别把正常进度也弹出来。
  const wrap = document.getElementById('logwrap');
  if (wrap && /失败|错误|异常|error|Error|failed/i.test(t)) wrap.open = true;
}
/** 启动时回填历史日志：只写内容，不触发展开（历史里的旧错误不该撑开面板），
 *  但在折叠标题上标出条数，用户知道"里面有事，点开看"。 */
let logQuietCount = 0;
function logQuiet(t) {
  logBox.textContent += t + '\\n';
  logBox.scrollTop = logBox.scrollHeight;
  logQuietCount++;
  const sum = document.querySelector('#logwrap > summary');
  if (sum) sum.textContent = '运行日志 · ' + logQuietCount + ' 条提示';
}

// 【2026-11-18 主人要求】聊天里的图缩着显示，点一下全屏看原图，再点一下关掉
function showZoom(src) {
  const z = document.getElementById('zoom');
  document.getElementById('zoomimg').src = src;
  z.classList.add('on');
}
document.getElementById('zoom').onclick = () => document.getElementById('zoom').classList.remove('on');
chat.addEventListener('click', (e) => { const t = e.target; if (t && t.tagName === 'IMG' && t.src) showZoom(t.src); });

function renderFiles() {
  filesBox.innerHTML = '';
  attached.forEach((f, i) => {
    const el = document.createElement('div'); el.className = 'file';
    if (/\\.(png|jpe?g|webp|gif)$/i.test(f.path)) { const im = document.createElement('img'); im.src = f.url; el.appendChild(im); }
    const code = document.createElement('code'); code.textContent = f.path; code.title = f.path; el.appendChild(code);
    const del = document.createElement('button'); del.textContent = '×'; del.onclick = () => { attached.splice(i,1); renderFiles(); }; el.appendChild(del);
    filesBox.appendChild(el);
  });
}

const offline = document.getElementById('offline');
function showOffline(text) { offline.textContent = text; offline.style.display = 'block'; }
function hideOffline() { offline.style.display = 'none'; }
async function pingServer() {
  try {
    const r = await fetch('/models', { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    hideOffline();
    return await r.json();
  } catch (e) {
    showOffline('连不上本地服务（' + e.message + '）—— 那个黑色窗口可能被关掉了。请重新双击 start-ui.bat，然后按 F5 刷新本页。');
    return null;
  }
}
const fstatus = document.getElementById('fstatus');
function status(text, bad) { fstatus.textContent = text; fstatus.style.color = bad ? 'var(--danger-text)' : 'var(--text3)'; }
async function upload(file) {
  if (!file) return;
  try {
    const fd = new FormData(); fd.append('file', file);
    const res = await fetch('/upload', { method: 'POST', body: fd });
    const j = await res.json();
    if (j.path) { attached.push(j); renderFiles(); status('已加上 ' + attached.length + ' 个文件（存在 ' + j.path.replace(/[^\\\\]+$/, '') + '）'); }
    else status('上传失败：' + (j.error || '未知'), true);
  } catch (err) {
    status('上传失败：' + err.message, true);
    pingServer();
  }
}
const picker = document.getElementById('picker');
document.getElementById('pick').onclick = () => picker.click();
picker.onchange = async () => { for (const f of picker.files) await upload(f); picker.value = ''; };

document.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('on'); });
document.addEventListener('dragleave', (e) => { if (e.relatedTarget === null) drop.classList.remove('on'); });
document.addEventListener('drop', async (e) => {
  e.preventDefault(); drop.classList.remove('on');
  const list = Array.from(e.dataTransfer.files || []);
  if (!list.length) { status('没收到文件：如果你是从网页上拖的图，请先右键"图片另存为"到本地再拖；也可以点"＋ 选择文件"', true); return; }
  for (const f of list) await upload(f);
});
document.addEventListener('paste', async (e) => {
  for (const item of e.clipboardData.items) if (item.kind === 'file') await upload(item.getAsFile());
});

async function send() {
  if (busy) { status('上一条还在处理中，等它跑完再点（出图要 1~2 分钟）', true); return; }
  const text = input.value.trim();
  if (!text && !attached.length) { status('先打一句话，或先加一张图（点 ＋选择文件 / 拖进来 / Ctrl+V 粘贴）', true); input.focus(); return; }
  busy = true; sendBtn.disabled = true; sendBtn.textContent = '处理中…'; logBox.textContent = '';
  // 【2026-11-18 主人要求】把这次的附件留一份：① 贴进"我"那条气泡里（回头能看见当时用的哪张图）
  // ② 万一这次失败，把图放回输入框 —— 不用重新选图、重新打指令
  const sent = attached.slice();
  let full = text;
  if (sent.length) full += '\\n\\n[附件（本地路径，直接用）]\\n' + sent.map(f => '- ' + f.path).join('\\n');
  const meBubble = bubble('me', text + (sent.length ? '\\n（附 ' + sent.length + ' 个文件）' : ''));
  for (const f of sent) {
    if (/[.](png|jpe?g|webp|gif)$/i.test(f.path)) {
      const im = document.createElement('img');
      im.src = f.url; im.title = f.path;
      meBubble.appendChild(im);
    }
  }
  input.value = ''; attached = []; renderFiles();
  const ai = bubble('ai', '正在处理…');
  const t0 = Date.now();
  status('正在处理…（出图通常 1~2 分钟，别关窗口）');
  const es = new EventSource('/chat?sid=' + sid + '&m=' + encodeURIComponent(full));
  es.addEventListener('log', (ev) => log(ev.data));
  es.addEventListener('done', (ev) => {
    const j = JSON.parse(ev.data);
    history = j.history || history;
    ai.textContent = j.reply || '(没有回复)';
    (String(j.reply).match(/https?:\\/\\/[^\\s)]+\\.(png|jpe?g|webp)/gi) || []).forEach((u) => { const im = document.createElement('img'); im.src = u; ai.appendChild(im); });
    if (j.called && j.called.length) log('（调了：' + Array.from(new Set(j.called)).join(', ') + '）');
    es.close(); busy = false; sendBtn.disabled = false; sendBtn.textContent = '发送'; chat.scrollTop = chat.scrollHeight;
    status('完成（用了 ' + Math.round((Date.now() - t0) / 1000) + ' 秒）');
  });
  es.addEventListener('fail', (ev) => {
    ai.textContent = '出错：' + ev.data;
    // 【2026-11-18 主人要求】失败不许丢图和指令：附件放回输入框，再给一个「重试」按钮
    if (sent.length) { attached = sent.slice(); renderFiles(); }
    const retry = document.createElement('button');
    retry.className = 'retry';
    retry.textContent = '重试（用同样的图和指令）';
    retry.onclick = () => { if (busy) return; input.value = text; attached = sent.slice(); renderFiles(); send(); };
    ai.appendChild(document.createElement('br'));
    ai.appendChild(retry);
    es.close(); busy = false; sendBtn.disabled = false; sendBtn.textContent = '发送';
    status(sent.length ? '出错（图和指令都还在，点「重试」或直接再发一次）' : '出错，看上面那条', true);
  });
}
sendBtn.onclick = send;
// Enter 直接发送（Shift+Enter 换行）—— 之前只认 Ctrl+Enter，很多人按了回车以为按钮坏了
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
});
// 【2026-11-30 审美整改】原来这里塞一条 sys 气泡当说明，导致聊天区永远非空、
// 新用户看到的还是"一片黑 + 一行灰字"。说明改由 #empty 空态承担（见 HTML），
// 有对话后空态自动消失，不会重复出现。

// ---- 模型下拉：从网关的 /v1/models 拉，改完自动存 ----
const agentSel = document.getElementById('m-agent'), imageSel = document.getElementById('m-image'), visionInp = document.getElementById('m-vision');
/*
 * 填下拉框。
 *
 * 【2026-11-18 主人报】原来是"存的值不在列表里就 unshift 到最前面"——
 * 结果平台上**根本没有的模型**（比如存量设置里的 gpt-image-1.5 / gemini-3.5-flash）被显示在第一位，
 * 看着像能用，其实一选就报错。现在：**只显示平台真实清单里的模型**，
 * 存的值不在清单里 → 换成 default/recommended（并在日志里说清换了什么）。
 */
function fillSelect(sel, list, value, recommend) {
  sel.innerHTML = '';
  const all = list.slice();
  all.forEach((v) => { const o = document.createElement('option'); o.value = v; o.textContent = v; sel.appendChild(o); });
  if (value && all.includes(value)) { sel.value = value; return; }
  const pick = (recommend && all.includes(recommend)) ? recommend : (all[0] || '');
  sel.value = pick;
  if (value) logQuiet('（' + sel.id + ' 你之前选的「' + value + '」平台上没有，已改用「' + pick + '」）');
}
async function loadModels() {
  try {
    const j = await pingServer();
    if (!j) return;
    const list = j.models || [], cur = j.current || {};
    const talkList = list.filter((m) => !/image/i.test(m));
    const imgList = list.filter((m) => /image/i.test(m));
    fillSelect(agentSel, talkList, cur.agentModel, 'gpt-5.6-sol');   // 对话必须支持 tool calling
    fillSelect(imageSel, imgList, cur.imageModel, 'gpt-image-2');    // 2026-11-18 实测 gpt-image-2 可用
    // 视觉：下拉 = 平台清单里全部非生图模型；末尾加一项「手动输入其它模型」
    //（平台清单会漏：实测 gemini-3.5-flash 不在清单里却能用）
    visionInp.innerHTML = '';
    talkList.forEach((m) => { const o = document.createElement('option'); o.value = m; o.textContent = m; visionInp.appendChild(o); });
    const customOpt = document.createElement('option');
    customOpt.value = '__custom__';
    customOpt.textContent = '✍ 手动输入其它模型…';
    visionInp.appendChild(customOpt);
    if (cur.visionModel && talkList.includes(cur.visionModel)) {
      visionInp.value = cur.visionModel;
    } else if (cur.visionModel) {
      // 存的值不在清单里：加一条临时选项（标明"不在清单里"）并选中 —— 不悄悄改掉你的选择
      const o = document.createElement('option');
      o.value = cur.visionModel;
      o.textContent = cur.visionModel + '（不在平台清单里）';
      visionInp.insertBefore(o, visionInp.firstChild);
      visionInp.value = cur.visionModel;
      logQuiet('（视觉模型「' + cur.visionModel + '」不在平台模型清单里 —— 能不能用不确定。实测最快的是 gemini-3.7-flash，13.7 秒）');
    } else {
      visionInp.value = talkList.includes('gemini-3.7-flash') ? 'gemini-3.7-flash' : (talkList[0] || '');
    }
    if (!list.length) logQuiet('（没取到模型清单，用默认值；网关：' + (j.error || '未知') + '）');
  } catch (e) { logQuiet('模型清单取不到：' + e.message); }
}
async function saveModels() {
  const body = { agentModel: agentSel.value, imageModel: imageSel.value, visionModel: visionInp.value.trim() };
  await fetch('/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  log('已保存模型：对话 ' + body.agentModel + '｜生图 ' + body.imageModel + '｜视觉 ' + body.visionModel);
}
agentSel.onchange = saveModels;
imageSel.onchange = saveModels;
// 【2026-11-18】视觉是下拉框：选到「✍ 手动输入其它模型…」就弹输入框，把名字加进列表并选中
visionInp.onchange = () => {
  if (visionInp.value !== '__custom__') { saveModels(); return; }
  const name = prompt('输入视觉模型名（例如 gemini-3.5-flash）：', 'gemini-3.7-flash');
  if (!name || !name.trim()) { visionInp.value = 'gemini-3.7-flash'; saveModels(); return; }
  const o = document.createElement('option');
  o.value = name.trim();
  o.textContent = name.trim() + '（手填）';
  visionInp.insertBefore(o, visionInp.firstChild);
  visionInp.value = name.trim();
  saveModels();
};
loadModels();
</script></body></html>`

/* ---------------- 模型选择（主人 2026-11-16：他有一个"所有模型都能用"的渠道） ---------------- */

export interface UiModelSettings {
  agentModel: string
  imageModel: string
  visionModel: string
}

export const DEFAULT_UI_MODELS: UiModelSettings = {
  agentModel: 'gpt-5.6-sol',   // 对话/选工具，**必须支持 tool calling**
  // 【2026-11-18 修】原来写 gpt-image-1.5 —— 平台模型清单里**已经没有这个了**（主人报"显示了平台上没有的模型"）。
  // 现在平台在售的是 gpt-image-2 / 2.5-flare / 2.5-sunburst / 2.6-flare / 2.6-sunburst；今天实测 gpt-image-2 可用。
  imageModel: 'gpt-image-2',
  // 看图拆解。2026-11-16 实测：gpt-5.6-terra 6.6 秒（最快）、claude-sonnet-5 16.9 秒、
  // gpt-5.4-mini 32.4 秒；gemini-4-argon 实测拿不到账号 → 默认用最快的那个（见 gateway.ts）。
  // 【2026-11-18 实测】gemini-3.7-flash 拆解 13.7 秒（claude-sonnet-5 35.1 秒、gemini-4-argon 220 秒）→ 默认换最快的
  visionModel: 'gemini-3.7-flash',
}

function settingsFile(): string {
  return path.join(lessonsHome(), 'ui-settings.json')
}

function readUiSettings(): UiModelSettings {
  try {
    const raw = readFileSync(settingsFile(), 'utf8').replace(/^\uFEFF/, '')
    const data = JSON.parse(raw) as Partial<UiModelSettings>
    return { ...DEFAULT_UI_MODELS, ...data }
  } catch {
    return { ...DEFAULT_UI_MODELS }
  }
}

function writeUiSettings(next: Partial<UiModelSettings>): UiModelSettings {
  const merged = { ...readUiSettings(), ...next }
  mkdirSync(path.dirname(settingsFile()), { recursive: true })
  writeFileSync(settingsFile(), JSON.stringify(merged, null, 2), 'utf8')
  return merged
}

/* ------------------------------------------------------------------ *
 * 会话落盘（主人 2026-11-18 选的 A 方案）
 *
 * 【为什么】原来对话历史只存在内存里、会话 ID 每次打开页面随机生成 →
 * 关掉网页再打开就等于全新对话。现在：
 *   · 浏览器只用 localStorage 存**一个会话 ID**（几十字节，不碰缓存）；
 *   · 真正的对话历史落盘到 ~/.chenshu-image/sessions/<sid>.json；
 *   · 关掉页面、甚至重启服务，回来还是接上上次（前提：同一个 sid）。
 *
 * 【防撑满】两道闸门：每个会话只留最近 40 条消息；磁盘上最多留 20 个会话，旧的自动删。
 * ------------------------------------------------------------------ */
function sessionsDir(): string {
  return path.join(lessonsHome(), 'sessions')
}

/** 每个会话最多保留的消息条数（一条 = user 或 assistant 的一轮） */
const MAX_SESSION_MESSAGES = 40
/** 磁盘上最多保留几个会话，超了删最旧的 */
const MAX_SESSION_FILES = 20

function sessionFile(sid: string): string {
  const safe = String(sid || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'default'
  return path.join(sessionsDir(), safe + '.json')
}

function loadSession(sid: string): AgentMessage[] {
  try {
    const data = JSON.parse(readFileSync(sessionFile(sid), 'utf8').replace(/^\uFEFF/, '')) as { messages?: AgentMessage[] }
    return Array.isArray(data.messages) ? data.messages : []
  } catch {
    return []
  }
}

function saveSession(sid: string, messages: AgentMessage[]): void {
  try {
    mkdirSync(sessionsDir(), { recursive: true })
    writeFileSync(
      sessionFile(sid),
      JSON.stringify({ sid, updatedAt: new Date().toISOString(), messages: messages.slice(-MAX_SESSION_MESSAGES) }, null, 2),
      'utf8',
    )
    const files = readdirSync(sessionsDir())
      .filter((f) => f.endsWith('.json'))
      .map((f) => ({ f, t: statSync(path.join(sessionsDir(), f)).mtimeMs }))
      .sort((a, b) => b.t - a.t)
    for (const old of files.slice(MAX_SESSION_FILES)) rmSync(path.join(sessionsDir(), old.f), { force: true })
  } catch {
    // 落盘失败不影响聊天本身
  }
}

export function startWebUi(cfg: GatewayConfig, options: WebUiOptions = {}): { url: string; close: () => void } {
  const sessions = new Map<string, AgentMessage[]>()
  const uploadDir = path.join(lessonsHome(), 'uploads')
  // 三个模型（对话/生图/视觉），页面可改、存在 ui-settings.json
  let currentModels = readUiSettings()

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')

    if (url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(PAGE)
      return
    }

    // 文件预览：只允许读 uploads 目录里的东西（不让人拿它当任意文件读取器）
    if (url.pathname === '/file') {
      const target = path.resolve(url.searchParams.get('p') || '')
      if (!target.startsWith(path.resolve(uploadDir))) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('forbidden')
        return
      }
      import('node:fs').then(({ createReadStream, statSync }) => {
        try {
          const stat = statSync(target)
          res.writeHead(200, { 'Content-Type': 'image/*', 'Content-Length': String(stat.size) })
          createReadStream(target).pipe(res)
        } catch {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('not found')
        }
      })
      return
    }

    // 模型清单：把网关的 /v1/models 转给页面（下拉框用）
    if (url.pathname === '/models') {
      const reply = (code: number, obj: unknown): void => {
        res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify(obj))
      }
      fetch(`${cfg.baseUrl.replace(/\/+$/, '')}/v1/models`, { headers: { Authorization: `Bearer ${cfg.imageKey}` } })
        .then(async (r) => {
          const body: any = await r.json().catch(() => null)
          const ids: string[] = (body?.data || []).map((m: any) => String(m.id)).filter(Boolean)
          reply(200, { models: ids, current: currentModels })
        })
        .catch((error) => reply(200, { models: [], current: currentModels, error: error instanceof Error ? error.message : String(error) }))
      return
    }

    // 改模型：页面一改就存（下次开界面还是这套）
    if (url.pathname === '/settings' && req.method === 'POST') {
      const chunks: Buffer[] = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Partial<UiModelSettings>
          currentModels = writeUiSettings(body)
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: true, current: currentModels }))
        } catch (error) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }))
        }
      })
      return
    }

    // 上传：把拖进来的文件落到 uploads/，回它的**绝对路径**（Agent 只认路径/直链）
    if (url.pathname === '/upload' && req.method === 'POST') {
      const chunks: Buffer[] = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', async () => {
        try {
          const body = Buffer.concat(chunks)
          const boundary = (req.headers['content-type'] || '').split('boundary=')[1]
          const nameMatch = body.toString('latin1').match(/filename="([^"]*)"/)
          // 浏览器把中文文件名按 UTF-8 塞进 header，这里按 latin1 读出来是乱码 → 转回 UTF-8
          const rawName = nameMatch?.[1] || 'upload.png'
          const shownName = (() => {
            try { return Buffer.from(rawName, 'latin1').toString('utf8') } catch { return rawName }
          })()
          /*
           * 【2026-11-16 实测踩到】文件名带中文时：
           *   ① curl/Node 上传会变乱码；② 更要命的是**模型拿到中文路径会抄错**（LLM 复制非 ASCII 路径不可靠）
           * 所以落盘用**纯 ASCII 名**（只留字母数字点横线），原名只用来显示。
           */
          const ext = (shownName.match(/\.[A-Za-z0-9]{1,5}$/) || [''])[0].toLowerCase()
          const safeBase = shownName.replace(/\.[A-Za-z0-9]{1,5}$/, '').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 40) || 'upload'
          const name = `${safeBase}${ext || '.png'}`
          const start = body.indexOf(Buffer.from('\r\n\r\n')) + 4
          const file = boundary ? body.subarray(start, body.lastIndexOf(Buffer.from('--' + boundary)) - 2) : body
          await mkdir(uploadDir, { recursive: true })
          const target = path.join(uploadDir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${name}`)
          await writeFile(target, file)
          // 一定要回一个能预览的 url —— 之前只回 path，页面拿不到图就"看着像没上传成功"
          const preview = '/file?p=' + encodeURIComponent(target)
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ path: target, name: shownName, savedName: name, size: file.length, url: preview }))
        } catch (error) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }))
        }
      })
      return
    }

    // 打开页面时把上次的对话贴回来（前端 localStorage 里存着同一个 sid）
    if (url.pathname === '/history') {
      const sid = url.searchParams.get('sid') || ''
      const messages = sessions.get(sid) || loadSession(sid)
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ messages, sid }))
      return
    }

    // 聊天：SSE，边跑边把工具日志推给页面
    if (url.pathname === '/chat') {
      const sid = url.searchParams.get('sid') || 'default'
      const message = url.searchParams.get('m') || ''
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' })
      const push = (event: string, data: string): void => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data).slice(1, -1)}\n\n`)
      }
      // 内存里没有就从磁盘捞（关掉页面/重启服务后还能接上）
      const history = sessions.get(sid) || loadSession(sid)
      /*
       * 【2026-11-18 主人报"刷新之后没有"】根因：会话原来是**一轮跑完**才落盘，
       * 跑批中途被中断（服务被杀 / 关窗口 / 断网）就一个字都没存下来。
       * 现在：**收到就先把"这一句 + 附件"存了**，之后跑完再覆盖成完整的一轮。
       */
      sessions.set(sid, [...history, { role: 'user', content: message }])
      saveSession(sid, [...history, { role: 'user', content: message }])
      // 用页面上选的模型跑（生图/视觉换 cfg，对话模型走 options.model）
      const sessionCfg: GatewayConfig = {
        ...cfg,
        imageModel: currentModels.imageModel || cfg.imageModel,
        visionModel: currentModels.visionModel || cfg.visionModel,
      }
      askAgent(sessionCfg, message, history, (line) => push('log', line), { maxSteps: 8, model: currentModels.agentModel })
        .then((turn) => {
          sessions.set(sid, turn.history)
          saveSession(sid, turn.history)
          res.write(`event: done\ndata: ${JSON.stringify({ reply: turn.reply, history: turn.history, called: turn.called })}\n\n`)
          res.end()
        })
        .catch((error) => {
          push('fail', error instanceof Error ? error.message : String(error))
          res.end()
        })
      return
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('not found')
  })

  const port = options.port || 8787
  let actualPort = port
  server.on('error', () => {
    // 端口被占就换一个（最多试 5 个）
    if (actualPort < port + 5) {
      actualPort += 1
      server.listen(actualPort, '127.0.0.1')
    }
  })
  server.listen(actualPort, '127.0.0.1')
  server.once('listening', () => {
    const address = server.address()
    if (address && typeof address === 'object') actualPort = address.port
  })

  const url = `http://127.0.0.1:${actualPort}`
  return {
    url,
    close: () => server.close(),
  }
}

/** 打开系统默认浏览器（Windows / macOS / Linux）。 */
export function openBrowser(url: string): void {
  try {
    if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref()
    else if (process.platform === 'darwin') spawn('open', [url], { detached: true, stdio: 'ignore' }).unref()
    else spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref()
  } catch {
    // 打不开就算了，把地址打给用户自己点
  }
}

/**
 * 找一个能开「应用窗口」的 Chromium 内核浏览器（Windows 上先用 Edge）。
 *
 * 【2026-11-28 主人要求】「外观以及展现形式以一个小的可以在电脑上的桌面展示的形式去弄，
 * 相当于一个简易版的 DSH」。
 *
 * 为什么不直接上 Electron：Electron 要装两百多兆的运行时、还要单独打包。
 * 系统里已经有 Edge（Win10/11 自带），用它的 `--app=` 模式开出来的就是**没有地址栏、
 * 没有标签页、没有书签栏**的独立窗口，任务栏里也是一个单独的窗口 —— 看起来就是个桌面小软件。
 * 成本为零，不改依赖。
 */
function findChromiumBrowser(): string | null {
  if (process.platform !== 'win32') return null
  const pf = process.env.PROGRAMFILES || 'C:\\Program Files'
  const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)'
  const local = process.env.LOCALAPPDATA || ''
  const candidates = [
    path.join(pf86, 'Microsoft\\Edge\\Application\\msedge.exe'),
    path.join(pf, 'Microsoft\\Edge\\Application\\msedge.exe'),
    path.join(local, 'Microsoft\\Edge\\Application\\msedge.exe'),
    path.join(pf, 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(pf86, 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(local, 'Google\\Chrome\\Application\\chrome.exe'),
  ].filter(Boolean)
  for (const exe of candidates) {
    try {
      if (statSync(exe).isFile()) return exe
    } catch {
      // 没装就试下一个
    }
  }
  return null
}

/** 桌面窗口自己的配置目录：和主人日常用的浏览器互不干扰。 */
function desktopProfileDir(): string {
  return path.join(os.homedir(), '.chenshu-image', 'desktop-profile')
}

/**
 * 用独立窗口打开界面（看起来像桌面软件）。
 *
 * 两个关键参数：
 *   - `--app=<url>`：去掉地址栏 / 标签页 / 书签栏，只留内容区；
 *   - `--user-data-dir=<独立目录>`：不复用主人平时的 Edge 配置。
 *     不复用还有个必须的理由：Edge 已经有窗口在跑时，新开的 `--app` 会被当成
 *     「在已有窗口里开个标签」，**参数直接失效**，就退回成普通网页了。
 *
 * 找不到 Edge/Chrome 时**退回打开默认浏览器**（返回 false），不报错。
 */
export function openDesktopWindow(url: string, options: { width?: number; height?: number } = {}): boolean {
  const exe = findChromiumBrowser()
  if (!exe) return false
  const width = options.width ?? 1180
  const height = options.height ?? 780
  try {
    const profile = desktopProfileDir()
    mkdirSync(profile, { recursive: true })
    const args = [
      `--app=${url}`,
      `--user-data-dir=${profile}`,
      `--window-size=${width},${height}`,
      '--window-position=140,90',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-features=Translate',
    ]
    spawn(exe, args, { detached: true, stdio: 'ignore' }).unref()
    return true
  } catch {
    return false
  }
}

export { os }
