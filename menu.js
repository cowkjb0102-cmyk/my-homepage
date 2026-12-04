// 휴대폰 화면에서 ☰ 버튼으로 메뉴 열고 닫기
(function(){
  var h=document.querySelector(".site-header"); if(!h) return;
  var b=h.querySelector(".sh-burger");
  function set(open){h.classList.toggle("open",open);b.setAttribute("aria-expanded",open?"true":"false");b.setAttribute("aria-label",open?"메뉴 닫기":"메뉴 열기")}
  b.addEventListener("click",function(){set(!h.classList.contains("open"))});
  document.addEventListener("keydown",function(e){if(e.key==="Escape")set(false)});
  document.addEventListener("click",function(e){if(!h.contains(e.target))set(false)});
})();

// 배경음악: 미디어 라이브러리의 노래를 틀어요
// - 재생 방식(관리자가 미디어 라이브러리 → ♫ 배경음악에서 정함)
//     전체 순서대로: 고른 곡(없으면 가장 최근 곡)부터 라이브러리 순서대로 이어서, 마지막 곡 다음엔 처음으로
//     한 곡만 반복: 고른 곡 하나만 계속
// - 홈페이지에 들어오면 자동으로 재생을 시도해요.
//   브라우저가 소리 자동재생을 막으면, 화면을 처음 누르거나 키를 누를 때 바로 시작해요.
// - 상단 '음악 끄기'를 누르면 그 뒤로는 자동재생하지 않아요(다시 켜면 다시 자동재생).
// - 듣던 곡과 위치를 기억해서 다른 페이지로 가도 이어서 들려요.
// - 음악이 켜져 있으면 ⏭ 버튼으로 다음 곡으로 넘길 수 있어요(전체 순서대로일 때).
// - 페이지 안에서 다른 동영상/음악을 재생하면 배경음악은 잠시 멈춰요.
(function(){
  var h=document.querySelector(".site-header .sh-in"); if(!h||!window.fetch||!window.Audio) return;
  fetch("/api/media?bgm=1",{cache:"no-store"}).then(function(r){return r.json()}).then(function(d){
    if(d&&d.bgm&&d.bgm.url)setup(h,d);
  }).catch(function(){});
})();
function setup(h,d){
  var KEY_ON="bgm_on", KEY_POS="bgm_pos", KEY_ID="bgm_id", KEY_CUR="bgm_cur";
  function get(store,k){try{return window[store].getItem(k)}catch(e){return null}}
  function put(store,k,v){try{window[store].setItem(k,v)}catch(e){}}
  var start0=d.bgm;
  // 재생 목록: 전체 순서대로면 라이브러리의 음악 전부, 아니면 고른 곡 하나
  var list=(d.play!=="one"&&d.list&&d.list.length>1)?d.list.filter(function(x){return x&&x.url}):[start0];
  var multi=list.length>1;
  function indexOf(id){for(var i=0;i<list.length;i++)if(list[i].id===id)return i;return -1}
  // 관리자가 시작 곡을 바꿨으면 처음부터, 아니면 듣던 곡·위치부터
  if(get("sessionStorage",KEY_ID)!==start0.id){put("sessionStorage",KEY_ID,start0.id);put("sessionStorage",KEY_CUR,start0.id);put("sessionStorage",KEY_POS,"0")}
  var cur=indexOf(get("sessionStorage",KEY_CUR)); if(cur<0){cur=Math.max(0,indexOf(start0.id));put("sessionStorage",KEY_POS,"0")}

  var audio=new Audio(); audio.loop=!multi; audio.volume=0.5; audio.preload="auto";
  var btn=document.createElement("button"); btn.type="button"; btn.className="sh-music";
  btn.innerHTML='<span class="eq" aria-hidden="true"><i></i><i></i><i></i></span><span class="lbl"></span>';
  h.appendChild(btn);
  var nextBtn=null;
  if(multi){
    nextBtn=document.createElement("button"); nextBtn.type="button"; nextBtn.className="sh-next"; nextBtn.hidden=true;
    nextBtn.innerHTML='<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M5 5.5v13l9.5-6.5zM15.5 5.5h3v13h-3z"/></svg>';
    h.appendChild(nextBtn);
  }
  var credit=document.getElementById("bgm-credit");

  function track(){return list[cur]}
  function label(){
    var t=track(), on=!audio.paused;
    btn.title="지금 곡: "+t.name;
    btn.setAttribute("aria-label",(on?"배경음악 끄기: ":"배경음악 켜기: ")+t.name);
    if(nextBtn){nextBtn.setAttribute("aria-label","다음 곡"+(list[(cur+1)%list.length]?": "+list[(cur+1)%list.length].name:""));nextBtn.title=nextBtn.getAttribute("aria-label")}
    if(credit){credit.textContent="배경음악: "+t.name+(multi?" (라이브러리 "+list.length+"곡 차례대로)":"");credit.hidden=false}
  }
  function show(on){
    btn.classList.toggle("on",on);
    btn.setAttribute("aria-pressed",on?"true":"false");
    btn.querySelector(".lbl").textContent=on?"음악 끄기":"음악 켜기";
    if(nextBtn)nextBtn.hidden=!on;
    label();
  }
  function load(i,pos){
    cur=(i+list.length)%list.length;
    audio.src=track().url;
    put("sessionStorage",KEY_CUR,track().id);
    if(pos>0){audio.addEventListener("loadedmetadata",function once(){audio.removeEventListener("loadedmetadata",once);try{audio.currentTime=pos}catch(e){}})}
  }
  var waiting=false, fails=0;
  function start(){
    var p=audio.play(); show(true);
    if(p&&p.catch)p.catch(function(err){if(err&&err.name==="NotAllowedError"){show(false);waitForTap()}});
  }
  function stop(){audio.pause();show(false)}
  function next(){load(cur+1,0);put("sessionStorage",KEY_POS,"0");start()}
  // 브라우저가 자동재생을 막으면, 처음 누르는 순간 재생
  function waitForTap(){
    if(waiting)return; waiting=true;
    var evs=["pointerdown","keydown","touchend"];
    function go(e){
      if(e.target&&e.target.closest&&e.target.closest(".sh-music,.sh-next"))return;
      evs.forEach(function(t){document.removeEventListener(t,go,true)}); waiting=false;
      if(get("localStorage",KEY_ON)!=="0"&&audio.paused)start();
    }
    evs.forEach(function(t){document.addEventListener(t,go,true)});
  }
  btn.addEventListener("click",function(){
    if(audio.paused){put("localStorage",KEY_ON,"1");start()}else{put("localStorage",KEY_ON,"0");stop()}
  });
  if(nextBtn)nextBtn.addEventListener("click",next);
  // 곡이 끝나면 다음 곡 (한 곡 반복이면 audio.loop 로 계속)
  audio.addEventListener("ended",function(){if(multi)next()});
  audio.addEventListener("playing",function(){fails=0});
  // 파일을 못 읽는 곡은 건너뛰기 (모든 곡이 안 되면 멈춤)
  audio.addEventListener("error",function(){if(!multi||++fails>=list.length){stop();return}setTimeout(next,300)});
  // 페이지 안의 다른 동영상/음악이 재생되면 배경음악은 잠시 멈춤
  document.addEventListener("play",function(e){if(e.target!==audio&&!audio.paused)stop()},true);
  window.addEventListener("pagehide",function(){put("sessionStorage",KEY_CUR,track().id);if(!audio.paused)put("sessionStorage",KEY_POS,String(audio.currentTime))});

  load(cur,parseFloat(get("sessionStorage",KEY_POS))||0);
  show(false);
  // 직접 끈 적이 없으면 자동으로 재생
  if(get("localStorage",KEY_ON)!=="0")start();
}

// 방문자 수: 상단 메뉴에 '오늘 N · 누적 N' 표시
// 같은 브라우저는 하루에 한 번만 셉니다. 저장소가 아직 연결 안 됐으면 아무것도 안 보여요.
(function(){
  var h=document.querySelector(".site-header .sh-in"); if(!h||!window.fetch) return;
  var d=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Seoul"}).format(new Date());
  var seen=null; try{seen=localStorage.getItem("visit_day")}catch(e){}
  var first=seen!==d;
  fetch("/api/visits",{method:first?"POST":"GET",cache:"no-store"}).then(function(r){return r.json()}).then(function(v){
    if(!v||!v.enabled) return;
    if(first){try{localStorage.setItem("visit_day",d)}catch(e){}}
    var el=document.createElement("div"); el.className="sh-visits";
    el.setAttribute("aria-label","오늘 방문자 "+v.today+"명, 누적 방문자 "+v.total+"명");
    var f=function(n){return Number(n).toLocaleString("ko-KR")};
    el.innerHTML='<span><b>오늘</b> '+f(v.today)+'</span><i aria-hidden="true"></i><span><b>누적</b> '+f(v.total)+'</span>';
    h.appendChild(el);
  }).catch(function(){});
})();
