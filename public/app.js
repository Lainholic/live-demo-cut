let currentState = null;
let selectedTakeId = null;

function buildMediaUrl(relPath) {
  return "/media/" + relPath.split("/").map(encodeURIComponent).join("/");
}

function setStatus(msg) {
  const el = document.getElementById("statusBar");
  if (!msg) {
    el.classList.remove("visible");
    el.textContent = "";
  } else {
    el.classList.add("visible");
    el.textContent = msg;
  }
}

async function loadState() {
  const res = await fetch("/api/state");
  const data = await res.json();
  if (!res.ok) {
    setStatus("상태 불러오기 실패: " + (data.error || res.status));
    return;
  }
  currentState = data;
  render();
}

function selectTake(takeId) {
  selectedTakeId = takeId;
  render();
}

function playSceneClip(sceneId, relPath) {
  const player = document.getElementById("videoPlayer");
  document.getElementById("playerHeading").textContent = "씬 미리보기: " + sceneId;
  player.src = buildMediaUrl(relPath) + "?t=" + Date.now();
  player.play().catch(() => {});
}

async function rerunAll() {
  const btn = document.getElementById("rerunAllBtn");
  btn.disabled = true;
  setStatus("변경된 씬만 감지해 재녹화/재합성 중입니다...");
  try {
    const res = await fetch("/api/rerun", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Failed");
    selectedTakeId = data.take.takeId;
    setStatus(
      "완료: " + data.take.takeId + " 생성됨 (재사용 씬: " +
      data.take.reusedScenes.length + "개, 갱신 씬: " +
      data.take.updatedScenes.length + "개)"
    );
    await loadState();
  } catch (e) {
    setStatus("오류: " + e.message);
  } finally {
    btn.disabled = false;
  }
}

async function rerunScene(sceneId) {
  setStatus("씬 [" + sceneId + "] 만 다시 녹화·합성하는 중입니다...");
  try {
    const res = await fetch("/api/rerun", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sceneId })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Failed");
    selectedTakeId = data.take.takeId;
    setStatus("완료: 씬 [" + sceneId + "] 재녹화 후 " + data.take.takeId + " 생성됨");
    await loadState();
  } catch (e) {
    setStatus("오류: " + e.message);
  }
}

function createLink(text, relPath, isDownload) {
  const a = document.createElement("a");
  a.textContent = text;
  a.href = buildMediaUrl(relPath);
  if (isDownload) {
    a.setAttribute("download", "");
  } else {
    a.target = "_blank";
    a.rel = "noopener noreferrer";
  }
  return a;
}

function render() {
  const { scenario, manifest } = currentState;
  document.getElementById("projectTitle").textContent = scenario.title || scenario.name;

  const audioBadge = document.getElementById("audioModeBadge");
  if (scenario.audioMode === "tab-audio") {
    audioBadge.textContent = "앱 소리 동시 캡처 + 오토덕킹";
    audioBadge.className = "badge audio";
  } else {
    audioBadge.textContent = "무음 고속 촬영";
    audioBadge.className = "badge";
  }
  document.getElementById("ttsBadge").textContent = "TTS: " + scenario.tts.provider;

  const takes = manifest?.takes || [];
  if (!selectedTakeId && takes.length > 0) {
    selectedTakeId = takes[takes.length - 1].takeId;
  }

  const activeTake = takes.find((t) => t.takeId === selectedTakeId) || takes[takes.length - 1];
  const player = document.getElementById("videoPlayer");
  const takeBar = document.getElementById("takeBar");
  const downloadRow = document.getElementById("downloadRow");

  takeBar.replaceChildren();
  takes.forEach((t) => {
    const btn = document.createElement("button");
    btn.className = "take-pill" + (activeTake && t.takeId === activeTake.takeId ? " active" : "");
    btn.textContent = t.takeId + " (" + t.audioMode + ")";
    btn.addEventListener("click", () => selectTake(t.takeId));
    takeBar.appendChild(btn);
  });

  downloadRow.replaceChildren();
  if (activeTake) {
    document.getElementById("playerHeading").textContent = "최종 영상 — " + activeTake.takeId;
    document.getElementById("takeMeta").textContent =
      "재사용 " + activeTake.reusedScenes.length + " / 갱신 " + activeTake.updatedScenes.length;
    const nextUrl = buildMediaUrl(activeTake.finalVideoPath);
    if (!player.src.endsWith(nextUrl)) {
      player.src = nextUrl;
    }
    downloadRow.appendChild(createLink("MP4 다운로드", activeTake.finalVideoPath, true));
    downloadRow.appendChild(createLink("자막 (.srt)", activeTake.srtPath, false));
    downloadRow.appendChild(createLink("대본 (.md)", activeTake.transcriptPath, false));
  } else {
    document.getElementById("takeMeta").textContent = "아직 생성된 테이크가 없습니다.";
  }

  document.getElementById("sceneCount").textContent = "총 " + scenario.scenes.length + "개 씬";
  const list = document.getElementById("sceneList");
  list.replaceChildren();

  scenario.scenes.forEach((scene, idx) => {
    const cached = manifest?.scenes?.[scene.id];
    const card = document.createElement("div");
    card.className = "scene-item";

    const top = document.createElement("div");
    top.className = "scene-top";

    const titleWrap = document.createElement("div");
    const titleSpan = document.createElement("span");
    titleSpan.className = "scene-title";
    titleSpan.textContent = (idx + 1) + ". " + scene.title;
    const idSpan = document.createElement("span");
    idSpan.className = "scene-id";
    idSpan.textContent = "#" + scene.id;
    titleWrap.appendChild(titleSpan);
    titleWrap.appendChild(idSpan);

    const badge = document.createElement("span");
    badge.className = "badge" + (cached?.hasAppAudio ? " audio" : "");
    badge.textContent =
      (cached ? cached.durationSec.toFixed(1) + "s" : "미녹화") +
      (cached?.hasAppAudio ? " · 앱소리" : "");

    top.appendChild(titleWrap);
    top.appendChild(badge);

    const narr = document.createElement("div");
    narr.className = "scene-narration";
    narr.textContent = scene.narration;

    const actions = document.createElement("div");
    actions.className = "scene-actions";

    if (cached) {
      const playBtn = document.createElement("button");
      playBtn.className = "secondary";
      playBtn.textContent = "씬 재생";
      playBtn.addEventListener("click", () => playSceneClip(scene.id, cached.composedPath));
      actions.appendChild(playBtn);
    }

    const rerunBtn = document.createElement("button");
    rerunBtn.className = "secondary";
    rerunBtn.textContent = "이 씬만 재녹화";
    rerunBtn.addEventListener("click", () => rerunScene(scene.id));
    actions.appendChild(rerunBtn);

    card.appendChild(top);
    card.appendChild(narr);
    card.appendChild(actions);
    list.appendChild(card);
  });
}

document.getElementById("rerunAllBtn").addEventListener("click", rerunAll);
loadState();
