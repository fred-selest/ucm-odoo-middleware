// ═══════════════════════════════════════════════════════════════════════════
// ══ WEBSOCKET MANAGEMENT ═══════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════════════════

let ws;
let wsLive = false; // flux temps réel actif (statut/journaux poussés par le serveur)

function connectWs() {
  if (!SESSION_TOKEN) return; // pas de flux d'appels sans session
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.onopen  = () => {
    // Le serveur exige l'authentification avant tout abonnement
    ws.send(JSON.stringify({ type: 'auth', token: SESSION_TOKEN }));
  };
  ws.onclose = (ev) => {
    wsLive = false;
    setWsStatus(false);
    if (ev.code === 4401) return; // session invalide : l'API renverra 401 → écran de connexion
    if (SESSION_TOKEN) setTimeout(connectWs, 3000);
  };
  ws.onmessage = ({ data }) => {
    let msg; try { msg = JSON.parse(data); } catch { return; }
    if (msg.type === 'authenticated') {
      wsLive = true;
      setWsStatus(true);
      subscribeToExtensions();
      fetchLogs(); // rattrape les lignes émises pendant la coupure
      return;
    }
    if (msg.type === 'status') { renderStatus(msg.data); return; }
    if (msg.type === 'log') { appendLog(msg.data); return; }
    if (msg.type === 'call:incoming') {
      addCallRow(msg.data, 'incoming');
      showIncomingCallPopup(msg.data);
      if (typeof showActiveCallBanner === 'function') showActiveCallBanner(msg.data);
      triggerBrowserNotification(msg.data);
    }
    if (msg.type === 'call:answered') updateCallRow(msg.data, 'answered');
    if (msg.type === 'call:hangup') {
      updateCallRow(msg.data, 'hangup');
      if (typeof hideActiveCallBanner === 'function') hideActiveCallBanner();
      if (currentIncomingCall && msg.data.uniqueId === currentIncomingCall.uniqueId) {
        setTimeout(closeIncomingCallModal, 2000);
      }
      setTimeout(() => { loadCallHistory(); loadFullJournal(jPage); fetchMissedCallsToday(); }, 500);
    }
    if (msg.type === 'contact') {
      updateCallContact(msg.data);
      // Mettre à jour la popup si elle est ouverte pour cet appel
      if (currentIncomingCall && msg.data.uniqueId === currentIncomingCall.uniqueId && msg.data.contact) {
        currentIncomingCall = { ...currentIncomingCall, contact: msg.data.contact };
        updateIncomingCallPopupContact(msg.data.contact);
      }
    }
    if (msg.type === 'agent:status_changed') fetchAgentStatus();
    if (msg.type === 'agent:dnd_changed') fetchAgentStatus();
  };
}

async function subscribeToExtensions() {
  try {
    const r = await apiFetch('/api/status');
    if (!r.ok) return;
    const d = await r.json();
    const extensions = d.ucm?.watchExtensions || [];
    
    if (extensions.length > 0) {
      for (const exten of extensions) {
        ws.send(JSON.stringify({ type: 'subscribe', extension: exten }));
      }
      console.log('Subscribed to extensions:', extensions);
    } else {
      ws.send(JSON.stringify({ type: 'subscribe', extension: '*' }));
      console.log('Subscribed to all extensions');
    }
  } catch (e) {
    console.error('Failed to subscribe to extensions:', e);
  }
}

function setWsStatus(ok) {
  document.getElementById('wsIndicator').className = 'status-dot ' + (ok ? 'dot-green' : 'dot-red');
  const lbl = document.getElementById('wsLabel');
  lbl.textContent = ok ? 'Connecté' : 'Déconnecté';
  lbl.className = ok ? 'text-success small' : 'text-danger small';
}

// ── Notifications navigateur ────────────────────────────────────────────────
function triggerBrowserNotification(call) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const title = call.contact?.name || call.callerIdName || call.callerIdNum || 'Appel entrant';
  const body  = `Poste ${call.exten || call.agentExten || '—'} — ${call.callerIdNum || ''}`;
  const n = new Notification(title, { body, icon: '/favicon.ico', tag: call.uniqueId });
  setTimeout(() => n.close(), 8000);
}

function requestNotifPermission() {
  if (!('Notification' in window)) return;
  if (Notification.permission === 'default') {
    Notification.requestPermission().then(p => {
      const btn = document.getElementById('notifPermBtn');
      if (btn) btn.style.display = p === 'granted' ? 'none' : '';
    });
  }
}
