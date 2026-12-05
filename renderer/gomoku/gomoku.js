import { SIZE, EMPTY, HUMAN, AI, DIFFICULTIES, initialBoard, cloneBoard, checkWin, isDraw, chooseMove } from './engine.mjs';
import { mountGomokuPvp } from './pvp.js';
import { createPvpClient } from '../pvp/pvp-client.js';
import { isPvpEnabled } from '../pvp/pvp-lobby.js';

const $ = (s) => document.querySelector(s);
const canvas = $('#gm-board'), ctx = canvas.getContext('2d');
const M = 48, STEP = 624 / 14;
const state = { board: initialBoard(), side: HUMAN, history: [], thinking: false, result: null, winCells: [], lastMove: null, worker: null, requestId: 0, difficulty: 'normal', hint: null, pvp: false, mySide: undefined };
let toastTimer = null;
function toast(text) { const el=$('#gm-toast'); el.textContent=text; el.classList.add('show'); clearTimeout(toastTimer); toastTimer=setTimeout(()=>el.classList.remove('show'),2200); }
function point(r,c){return{x:M+c*STEP,y:M+r*STEP};}

function drawBoard(){
  const grad=ctx.createLinearGradient(0,0,720,720);grad.addColorStop(0,'#d7a866');grad.addColorStop(.55,'#c4914e');grad.addColorStop(1,'#aa7437');
  ctx.fillStyle=grad;ctx.fillRect(0,0,720,720);
  ctx.strokeStyle='rgba(92,53,17,.16)';ctx.lineWidth=1;
  for(let y=0;y<720;y+=19){ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(720,y+8);ctx.stroke();}
  ctx.strokeStyle='#6d451d';ctx.lineWidth=1.7;
  for(let i=0;i<SIZE;i+=1){const a=point(i,0),b=point(i,14),c=point(0,i),d=point(14,i);ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.moveTo(c.x,c.y);ctx.lineTo(d.x,d.y);ctx.stroke();}
  ctx.fillStyle='#684119';
  for(const [r,c] of [[3,3],[3,11],[7,7],[11,3],[11,11]]){const{x,y}=point(r,c);ctx.beginPath();ctx.arc(x,y,4.2,0,Math.PI*2);ctx.fill();}
  ctx.strokeStyle='#5a3615';ctx.lineWidth=4;ctx.strokeRect(34,34,652,652);ctx.strokeStyle='rgba(255,235,185,.35)';ctx.lineWidth=1;ctx.strokeRect(40,40,640,640);
  ctx.fillStyle='rgba(83,49,17,.55)';ctx.font='12px "Microsoft YaHei",sans-serif';ctx.textAlign='left';ctx.fillText('15 × 15 · 自由连珠',48,28);
}

function renderStones(){
  const box=$('#gm-stones');box.innerHTML='';
  const winSet=new Set(state.winCells.map(([r,c])=>r*SIZE+c));
  for(let r=0;r<SIZE;r+=1)for(let c=0;c<SIZE;c+=1){
    const i=r*SIZE+c,v=state.board[i],{x,y}=point(r,c);
    const hit=document.createElement('button');hit.type='button';hit.className='hit';hit.style.left=`${x/720*100}%`;hit.style.top=`${y/720*100}%`;hit.dataset.r=r;hit.dataset.c=c;hit.setAttribute('aria-label',`${r+1}行${c+1}列${v?'已有棋子':'落子'}`);hit.addEventListener('click',()=>onSquare(r,c));box.appendChild(hit);
    if(v){const stone=document.createElement('span');stone.className=`stone ${v===AI?'black':'white'}${state.lastMove===i?' last':''}${winSet.has(i)?' win':''}`;stone.style.left=`${x/720*100}%`;stone.style.top=`${y/720*100}%`;box.appendChild(stone);}
  }
  if(state.hint!==null){const r=Math.floor(state.hint/SIZE),c=state.hint%SIZE,{x,y}=point(r,c);const dot=document.createElement('span');dot.className='hint-dot';dot.style.left=`${x/720*100}%`;dot.style.top=`${y/720*100}%`;box.appendChild(dot);}
}

function coord(i){const r=Math.floor(i/SIZE),c=i%SIZE;return`${String.fromCharCode(65+c)}${SIZE-r}`;}
function renderStatus(){
  const turn=$('#gm-turn');turn.classList.toggle('white',state.side===AI);
  turn.querySelector('span').textContent=state.result?'对局结束':state.pvp?(state.side===state.mySide?'轮到你落子':'等待对方落子'):state.side===AI?'白方思考中':'黑方走棋';
  $('#gm-status').textContent=state.result?(state.result===HUMAN?'黑方获胜':state.result===AI?'白方获胜':'和棋'):state.pvp?(state.side===state.mySide?'轮到你落子':'等待对方落子'):state.thinking?'AI 正在计算…':`等待${state.side===HUMAN?'黑方':'白方'}落子`;
  $('#gm-ply').textContent=String(state.history.length);
  // 联机模式禁用单机悔棋（联机悔棋属 Batch 5）与 AI 难度 / 提示。
  $('#gm-undo').disabled=!state.history.length||state.pvp;
  $('#gm-hint').disabled=state.thinking||Boolean(state.result)||state.pvp;
  const diff=$('#gm-difficulty');if(diff)diff.hidden=state.pvp;
  const diffDesc=$('#gm-difficulty-desc');if(diffDesc)diffDesc.hidden=state.pvp;
  const list=$('#gm-history');
  if(!state.history.length)list.innerHTML='<li class="empty">新对局尚未开始</li>';
  else{list.innerHTML=state.history.map((h,i)=>`<li><span>${i+1}.</span><span>${coord(h.index)}</span><span>${h.player===HUMAN?'黑':'白'}</span></li>`).join('');list.scrollTop=list.scrollHeight;}
  $('#gm-history-count').textContent=`${state.history.length} 手`;
}
function renderAll(){drawBoard();renderStones();renderStatus();}

function onSquare(r,c){
  if(state.result||state.thinking)return;
  // 联机模式：由联机核心裁决（不走单机 playHuman / requestAi）。
  if(state.pvp){
    if(!pvpHandle||!pvpHandle.isMyTurn())return;
    const i=r*SIZE+c;
    if(state.board[i]!==EMPTY){toast('这里已经有棋子');return;}
    state.hint=null;
    pvpHandle.move({i}).catch(()=>{});
    return;
  }
  if(state.side!==HUMAN)return;
  const i=r*SIZE+c;if(state.board[i]!==EMPTY){toast('这里已经有棋子');return;}
  state.hint=null;playHuman(i);
}
function playHuman(index){
  const r=Math.floor(index/SIZE),c=index%SIZE;
  state.history.push({board:cloneBoard(state.board),side:HUMAN,index,player:HUMAN});
  state.board[index]=HUMAN;state.lastMove=index;state.side=AI;
  const win=checkWin(state.board,r,c,HUMAN);
  if(win){finish(HUMAN,win.cells);return;}if(isDraw(state.board)){finish('draw',[]);return;}
  renderAll();
  // AI 门禁（Batch 1）：联机模式下绝不触发 AI。
  if(!state.pvp)requestAi();
}
function finish(result,cells){state.requestId+=1;state.result=result;state.winCells=cells||[];state.thinking=false;state.worker?.terminate();state.worker=null;renderAll();toast(result===HUMAN?'黑方五子连珠，恭喜获胜！':result===AI?'白方五子连珠':'棋盘已满，和棋');}
function abortAi(message){
  state.requestId+=1;state.worker?.terminate();state.worker=null;state.thinking=false;
  // 引擎失败时撤回人类上一手，保持黑白回合严格交替。
  const snap=state.history.pop();if(snap)state.board=cloneBoard(snap.board);
  state.side=HUMAN;state.result=null;state.winCells=[];state.hint=null;
  state.lastMove=state.history.at(-1)?.index??null;renderAll();toast(message);
}
/**
 * 创建 AI Worker（**唯一**的 `new Worker` 出口）。
 *
 * AI 门禁（Batch 1 / 设计 §4.1）：联机模式必须全部禁用 `requestAi` / `new Worker` / `hint`，
 * 且**不得创建 Worker 实例**。单机路径行为零变化。
 *
 * @returns {Worker|null} Worker 实例；联机模式返回 null
 */
function spawnWorker(){if(state.pvp)return null;return new Worker('./gomoku-worker.js',{type:'module'});}

function requestAi(){
  // AI 门禁：联机模式下直接返回（不置 thinking、不创建 Worker）。
  if(state.pvp)return;
  state.thinking=true;renderStatus();state.worker?.terminate();
  const worker=spawnWorker();
  if(!worker){state.thinking=false;return;}
  state.worker=worker;const id=++state.requestId,started=Date.now();
  worker.onmessage=(event)=>{
    if(id!==state.requestId)return;
    const data=event.data||{};state.thinking=false;$('#gm-engine').textContent=`${Date.now()-started} ms`;worker.terminate();state.worker=null;
    const m=data.move||{},r=Number(m.r),c=Number(m.c),index=Number(m.index);
    if(!data.ok||!Number.isInteger(r)||!Number.isInteger(c)||r<0||r>=SIZE||c<0||c>=SIZE||index!==r*SIZE+c||state.board[index]!==EMPTY){abortAi('引擎返回失败，已撤回上一手，请重试');return;}
    state.history.push({board:cloneBoard(state.board),side:AI,index,player:AI});state.board[index]=AI;state.lastMove=index;state.side=HUMAN;
    const win=checkWin(state.board,r,c,AI);if(win){finish(AI,win.cells);return;}if(isDraw(state.board)){finish('draw',[]);return;}renderAll();
  };
  worker.onerror=()=>{if(id!==state.requestId)return;abortAi('引擎加载失败，已撤回上一手，请重试');};
  worker.postMessage({id,board:state.board,player:AI,difficulty:state.difficulty});
}
function newGame(){if(state.pvp)return;state.requestId+=1;state.worker?.terminate();state.worker=null;state.board=initialBoard();state.side=HUMAN;state.history=[];state.thinking=false;state.result=null;state.winCells=[];state.lastMove=null;state.hint=null;$('#gm-engine').textContent='—';renderAll();toast('新对局开始，黑方先行');}
function undo(){if(state.pvp)return;if(!state.history.length)return;state.requestId+=1;state.worker?.terminate();state.worker=null;state.thinking=false;let snap=state.history.pop();if(snap&&snap.player===AI&&state.history.length)snap=state.history.pop();if(!snap){renderAll();return;}state.board=cloneBoard(snap.board);state.side=HUMAN;state.result=null;state.winCells=[];state.lastMove=state.history.at(-1)?.index??null;state.hint=null;renderAll();toast('已悔棋');}
function hint(){
  // AI 门禁（设计 §4.1 ④）：联机模式下 `hint()` 必须不可达（主线程直调 chooseMove）。
  if(state.pvp)return;
  if(state.thinking||state.result)return;const move=chooseMove(state.board,HUMAN,state.difficulty,{timeMs:500});if(move){state.hint=move.index;renderStones();toast(`建议落在 ${coord(move.index)}`);}
}
function bindWinbar(){const ctl=(action)=>window.buddyAPI?.companionAction?.(action,{target:'gomoku'})?.catch?.(()=>{});$('.ui-win-min')?.addEventListener('click',()=>ctl('windowMin'));$('.ui-win-max')?.addEventListener('click',()=>ctl('windowMax'));$('.ui-win-close')?.addEventListener('click',()=>window.close());}

// ───────────────────────── 联机模式接线（Batch 1 / T-B1-1） ─────────────────────────

/** @type {{destroy: function, enter: function, exit: function, isActive: function, move: function, isMyTurn: function, surrender: function, session: object}|null} */
let pvpHandle=null;

/**
 * 把联机核心快照同步进单机渲染状态（**只读渲染**，不再本地改棋盘）。
 * @param {object} snap 核心快照
 */
function applyPvpSnapshot(snap){
  state.board=snap.board.slice();
  state.side=snap.side;
  state.mySide=snap.mySide;
  state.history=snap.history.map((item)=>({board:item.board.slice(),side:item.side,index:item.mv.i,player:item.side}));
  state.lastMove=snap.history.length?snap.history[snap.history.length-1].mv.i:null;
  state.result=snap.result?snap.result.winner:null;
  state.winCells=snap.result?snap.result.cells.map((cell)=>cell.slice()):[];
  state.thinking=false;state.hint=null;
  renderAll();
}

/**
 * 进入联机模式：打开 AI 门禁并挂载联机面板。
 * @param {'host'|'guest'} role 角色
 */
function enterPvp(role){
  if(!pvpHandle)return;
  state.pvp=true;
  state.requestId+=1;state.worker?.terminate();state.worker=null;state.thinking=false;
  pvpHandle.enter(role);
  renderAll();toast('已进入联机模式，AI 已关闭');
}

/** 退出联机模式，恢复单机。 */
function exitPvp(){
  if(!pvpHandle)return;
  pvpHandle.exit();
  state.pvp=false;state.mySide=undefined;
  newGame();toast('已回到单机模式');
}

/**
 * 挂载联机面板与「单机 / 联机」模式开关。
 *
 * `pvp.enabled=false` 或 `buddyAPI` 未暴露联机方法时：**不创建任何联机 DOM 节点、
 * 不订阅 PVP_EVENT、零 socket**，开关与面板一并隐藏，单机零感知。
 */
async function bindPvp(){
  const toggle=$('#gm-mode');const panel=$('#gm-pvp');const surrenderBtn=$('#gm-surrender');
  if(!toggle||!panel)return;
  if(!window.buddyAPI||typeof window.buddyAPI.pvpHostStart!=='function'){
    toggle.hidden=true;panel.hidden=true;return;
  }
  const client=createPvpClient();
  if(!(await isPvpEnabled(client))){
    toggle.hidden=true;panel.hidden=true;return;
  }
  pvpHandle=mountGomokuPvp({
    container:panel,
    client,
    onEnter:()=>{state.pvp=true;},
    onExit:()=>{state.pvp=false;},
    onSnapshot:applyPvpSnapshot,
    onSettled:(info)=>{toast(info.outcome==='win'?'联机对局：你赢了':info.outcome==='lose'?'联机对局：你输了':'联机对局：和棋');},
    onError:(message)=>toast(message)
  });
  panel.hidden=true;
  toggle.addEventListener('change',(event)=>{if(event.target.value==='pvp')enterPvp('host');else exitPvp();});
  if(surrenderBtn){surrenderBtn.addEventListener('click',()=>{if(state.pvp&&pvpHandle)pvpHandle.surrender().catch(()=>{});});}
}

function init(){drawBoard();renderAll();bindWinbar();$('#gm-new').addEventListener('click',newGame);$('#gm-undo').addEventListener('click',undo);$('#gm-hint').addEventListener('click',hint);$('#gm-difficulty').addEventListener('change',(e)=>{state.difficulty=e.target.value;$('#gm-difficulty-desc').textContent={easy:'较低搜索深度并保留随机性，适合轻松入门。',normal:'两层攻防评估，会取胜与封堵明显威胁。',hard:'四层搜索，识别活三、冲四与组合威胁。',unbeatable:'六层迭代加深与更长思考时间，最强挑战。'}[state.difficulty];});bindPvp();}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();
window.__buddyGomoku={version:'3.5.0',state:()=>({...state,board:state.board.slice(),worker:Boolean(state.worker),winCells:state.winCells.map(x=>x.slice())}),newGame,undo,hint,play:(r,c)=>{if(state.side===HUMAN&&!state.thinking&&!state.result&&state.board[r*SIZE+c]===EMPTY)playHuman(r*SIZE+c);},difficulties:Object.keys(DIFFICULTIES)};
