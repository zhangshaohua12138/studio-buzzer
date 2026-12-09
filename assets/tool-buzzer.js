/* 小系统 · 现场抢答计分屏 */
(function(){
  "use strict";

  var $ = function(id){ return document.getElementById(id); };

  var PLAYERS = [
    { id: "A", name: "一号台", team: "城东街道" },
    { id: "B", name: "二号台", team: "城南街道" },
    { id: "C", name: "三号台", team: "区教育局" },
    { id: "D", name: "四号台", team: "区卫健委" },
    { id: "E", name: "五号台", team: "区应急局" },
    { id: "F", name: "六号台", team: "区总工会" }
  ];

  var QS = [
    { type: "单选题", t: "我国安全生产工作的方针是什么？",
      opts: ["安全第一、预防为主、综合治理", "效益优先、安全生产", "谁主管、谁负责", "边生产、边整改"], ans: 0 },
    { type: "单选题", t: "灭火器压力表的指针落在哪个区域，说明还能正常使用？",
      opts: ["红色区", "绿色区", "黄色区", "黑色区"], ans: 1 },
    { type: "单选题", t: "发现有人触电，应该先做什么？",
      opts: ["直接用手拉开他", "先切断电源或用绝缘物挑开电线", "先泼水降温", "先拍照记录现场"], ans: 1 },
    { type: "单选题", t: "消防车通道的净宽度和净空高度，一般不得小于多少米？",
      opts: ["2 米", "3 米", "4 米", "5 米"], ans: 2 },
    { type: "单选题", t: "生产经营单位对新入职员工的三级安全教育，指的是哪三级？",
      opts: ["厂级、车间级、班组级", "国家、省、市", "岗前、岗中、岗后", "理论、实操、考核"], ans: 0 }
  ];

  var COUNT_SEC = 3;
  var ANSWER_SEC = 15;

  var state = {
    qi: 0,
    phase: "idle",
    winner: null,
    revealed: false,
    scores: {},
    openAt: 0,
    deadline: 0,
    ms: 0
  };

  var tick = null;

  PLAYERS.forEach(function(p){ state.scores[p.id] = 0; });

  function resetQ(){
    state.phase = "idle";
    state.winner = null;
    state.revealed = false;
    state.ms = 0;
    clearInterval(tick); tick = null;
    $("bzBar").style.width = "0%";
    $("bzWinner").classList.remove("on");
    $("bzStatus").textContent = "待开始";
    $("bzCount").textContent = "--";
    $("bzCount").classList.remove("hot");
    render();
  }

  function render(){
    var q = QS[state.qi];
    $("bzNo").textContent = "第 " + (state.qi + 1) + " 题 / 共 " + QS.length + " 题";
    $("bzType").textContent = q.type;
    $("bzQ").textContent = q.t;
    $("bzOpts").innerHTML = q.opts.map(function(o, i){
      var cls = (state.revealed && i === q.ans) ? ' class="ans"' : "";
      return "<div" + cls + "><b>" + "ABCD"[i] + "</b><span>" + esc(o) + "</span></div>";
    }).join("");

    var keys = $("bzKeys");
    keys.innerHTML = PLAYERS.map(function(p, i){
      var hit = state.winner && state.winner.id === p.id ? " hit" : "";
      var dis = (state.phase === "count" || state.phase === "locked" || state.phase === "judged" || state.phase === "idle") ? " disabled" : "";
      return '<button type="button" data-p="' + p.id + '" class="' + hit.trim() + '"' + dis + '>' +
             "<b>" + p.name + "</b><span>" + p.team + "</span></button>";
    }).join("");
    [].slice.call(keys.querySelectorAll("button")).forEach(function(b){
      b.addEventListener("click", function(){ buzz(b.getAttribute("data-p")); });
    });

    var rows = PLAYERS.slice().sort(function(a, b){ return state.scores[b.id] - state.scores[a.id]; });
    var top = rows[0] && state.scores[rows[0].id] > 0 ? state.scores[rows[0].id] : null;
    $("bzBoard").innerHTML = rows.map(function(p, i){
      var lead = (top !== null && state.scores[p.id] === top) ? " lead" : "";
      return '<div class="row' + lead + '"><span class="rk">' + (i + 1) + '</span>' +
             "<span>" + p.name + " · " + p.team + "</span>" +
             '<span class="sc">' + state.scores[p.id] + "</span></div>";
    }).join("");
  }

  function esc(s){
    return String(s).replace(/[&<>"']/g, function(c){
      return ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c];
    });
  }

  function start(){
    if (state.phase === "idle" || state.phase === "judged" || state.phase === "timeout"){
      state.winner = null;
      state.revealed = false;
      state.phase = "count";
      $("bzWinner").classList.remove("on");
      var left = COUNT_SEC;
      $("bzStatus").textContent = "准备";
      $("bzCount").textContent = left;
      $("bzBar").style.width = "0%";
      render();
      clearInterval(tick);
      tick = setInterval(function(){
        left--;
        if (left > 0){
          $("bzCount").textContent = left;
        } else {
          clearInterval(tick);
          open();
        }
      }, 800);
    }
  }

  function open(){
    state.phase = "open";
    state.openAt = performance.now();
    state.deadline = state.openAt + ANSWER_SEC * 1000;
    $("bzStatus").textContent = "抢答开放";
    render();
    clearInterval(tick);
    tick = setInterval(function(){
      var now = performance.now();
      var left = Math.max(0, state.deadline - now);
      $("bzBar").style.width = (left / (ANSWER_SEC * 1000) * 100) + "%";
      if (left <= 0){
        clearInterval(tick);
        state.phase = "timeout";
        $("bzStatus").textContent = "时间到，无人抢答";
        $("bzCount").textContent = "0";
        $("bzBar").style.width = "0%";
        render();
      } else if (state.phase === "open"){
        var secs = Math.ceil(left / 1000);
        $("bzCount").textContent = secs;
        $("bzCount").classList.toggle("hot", secs <= 5);
        $("bzStatus").textContent = "抢答开放";
      }
    }, 80);
  }

  function buzz(pid){
    if (state.phase !== "open") return;
    var p = null;
    PLAYERS.forEach(function(x){ if (x.id === pid) p = x; });
    if (!p) return;
    state.ms = Math.round(performance.now() - state.openAt);
    state.winner = p;
    state.phase = "locked";
    clearInterval(tick);
    $("bzBar").style.width = (Math.max(0, state.deadline - performance.now()) / (ANSWER_SEC * 1000) * 100) + "%";
    $("bzStatus").textContent = "抢到，等判定";
    $("bzCount").textContent = "0";
    $("bzCount").classList.remove("hot");
    $("bzWinner").classList.add("on");
    $("bzWho").textContent = p.name + " · " + p.team;
    $("bzMs").textContent = "抢答用时 " + state.ms + " ms";
    render();
  }

  function judge(ok){
    if (state.phase !== "locked" || !state.winner) return;
    state.scores[state.winner.id] += ok ? 10 : -5;
    if (ok){
      state.phase = "judged";
      $("bzStatus").textContent = "答对，加 10 分";
      $("bzWinner").querySelector(".who").textContent = state.winner.name + " 答对 +10";
    } else {
      $("bzStatus").textContent = "答错，扣 5 分，其余队伍继续抢";
      $("bzWinner").classList.remove("on");
      state.winner = null;
      state.phase = "open";
      state.openAt = performance.now();
      state.deadline = state.openAt + 10 * 1000;
      open2();
      render();
      return;
    }
    render();
  }

  function open2(){
    clearInterval(tick);
    tick = setInterval(function(){
      var now = performance.now();
      var left = Math.max(0, state.deadline - now);
      $("bzBar").style.width = (left / (10 * 1000) * 100) + "%";
      if (left <= 0){
        clearInterval(tick);
        state.phase = "timeout";
        $("bzStatus").textContent = "时间到，本题结束";
        $("bzCount").textContent = "0";
        $("bzBar").style.width = "0%";
        render();
      } else if (state.phase === "open"){
        var secs2 = Math.ceil(left / 1000);
        $("bzCount").textContent = secs2;
        $("bzCount").classList.toggle("hot", secs2 <= 5);
        $("bzStatus").textContent = "重新抢答";
      }
    }, 80);
  }

  function next(){
    if (state.qi < QS.length - 1){
      state.qi++;
      resetQ();
    } else {
      clearInterval(tick);
      state.phase = "over";
      $("bzStatus").textContent = "比赛结束，共 " + QS.length + " 题";
      $("bzCount").textContent = "--";
      $("bzQ").textContent = "本场结束。最终得分在下方，主持人可以导出成绩。";
      $("bzOpts").innerHTML = "";
      $("bzBar").style.width = "0%";
      render();
    }
  }

  function full(){
    var el = $("bzMain");
    if (!document.fullscreenElement){
      if (el.requestFullscreen) el.requestFullscreen();
    } else {
      document.exitFullscreen();
    }
  }

  $("bzStart").addEventListener("click", start);
  $("bzRight").addEventListener("click", function(){ judge(true); });
  $("bzWrong").addEventListener("click", function(){ judge(false); });
  $("bzNext").addEventListener("click", next);
  $("bzFull").addEventListener("click", full);
  $("bzReveal").addEventListener("click", function(){
    state.revealed = !state.revealed;
    render();
  });
  $("bzReset").addEventListener("click", function(){
    state.qi = 0;
    PLAYERS.forEach(function(p){ state.scores[p.id] = 0; });
    resetQ();
  });

  addEventListener("keydown", function(e){
    if (e.target && /input|textarea|select/i.test(e.target.tagName)) return;
    if (/^[1-6]$/.test(e.key)){
      buzz(PLAYERS[Number(e.key) - 1].id);
    } else if (e.code === "Space"){
      e.preventDefault();
      start();
    }
  });

  render();
})();
