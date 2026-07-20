/**
 * Färsk — notifieringsjobb
 *
 * Körs t.ex. en gång per dag via cron på ditt homelab. Hämtar varorna och
 * push-prenumerationerna från Apps Script-backenden, och skickar en
 * riktig push-avisering (via Web Push) för varje enhet som har varor
 * som går ut inom NOTIFY_WITHIN_DAYS.
 *
 * Installation:
 *   npm init -y && npm install web-push
 *   node notify.js
 *
 * Cron (kör varje morgon kl 08:00):
 *   0 8 * * * cd /path/to/farsk && node notify.js >> notify.log 2>&1
 */
"use strict";
const webpush = require("web-push");
const fs = require("fs");
const path = require("path");

// ---- Konfiguration ----
const APPS_SCRIPT_URL   = process.env.FARSK_API_URL   || "PASTE_YOUR_APPS_SCRIPT_URL_HERE";
const NOTIFY_KEY        = process.env.FARSK_NOTIFY_KEY || "dS9QYAQsw_bfwt-uVbx36_KhrZBHB2ob";
const VAPID_PUBLIC_KEY  = process.env.FARSK_VAPID_PUBLIC  || "BCRHjtpuCoYx0-AG4iBK0BpbVwmH-QpZsfzwgX_zkbkUiCc-V5m3E1o4zpbf8ACNvL9VdQXyBb33NNDHt0OVLzo";
const VAPID_PRIVATE_KEY = process.env.FARSK_VAPID_PRIVATE || "_qIYtrc9LKj_B1OQrjfeddx0vk2JN4HKmoRT-mKpfoc";
const VAPID_SUBJECT     = process.env.FARSK_VAPID_SUBJECT || "mailto:example@example.com";
const NOTIFY_WITHIN_DAYS = 1; // avisera för varor som går ut idag eller imorgon
const STATE_FILE = path.join(__dirname, ".notify-state.json");

webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);

function todayKey() {
  return new Date().toISOString().slice(0, 10);
}

function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")); } catch (e) { return {}; }
}
function saveState(s) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(s));
}

async function main() {
  if (APPS_SCRIPT_URL.includes("PASTE_YOUR")) {
    console.error("Sätt FARSK_API_URL (eller redigera konstanten i notify.js) innan du kör detta.");
    process.exit(1);
  }

  const [itemsRes, subsRes] = await Promise.all([
    fetch(APPS_SCRIPT_URL).then(r => r.json()),
    fetch(`${APPS_SCRIPT_URL}?action=subs&key=${encodeURIComponent(NOTIFY_KEY)}`).then(r => r.json()),
  ]);

  if (subsRes.error) {
    console.error("Kunde inte hämta prenumerationer:", subsRes.error, "— kontrollera NOTIFY_KEY i Script Properties.");
    process.exit(1);
  }

  const items = itemsRes.items || [];
  const subs = subsRes.subs || [];
  const state = loadState();
  const today = todayKey();

  const DAY = 86400000;
  const expiring = items.filter(it => {
    if (it.status !== "active") return false;
    const daysLeft = Math.ceil((it.expiryAt - Date.now()) / DAY);
    return daysLeft <= NOTIFY_WITHIN_DAYS;
  });

  if (!expiring.length) {
    console.log(`[${today}] Inget går ut snart — ingen avisering skickad.`);
    return;
  }
  if (state.lastSentDate === today) {
    console.log(`[${today}] Redan skickat idag, hoppar över.`);
    return;
  }
  if (!subs.length) {
    console.log(`[${today}] ${expiring.length} vara/varor går ut snart, men ingen enhet har aktiverat aviseringar.`);
    return;
  }

  const names = expiring.map(it => it.name).slice(0, 5);
  const extra = expiring.length > 5 ? ` +${expiring.length - 5} till` : "";
  const body = expiring.length === 1
    ? `${names[0]} går ut snart.`
    : `${names.join(", ")}${extra} går ut snart.`;
  const payload = JSON.stringify({ title: "Färsk", body, url: "./" });

  let sent = 0, removed = 0;
  for (const sub of subs) {
    const pushSub = { endpoint: sub.endpoint, keys: sub.keys };
    try {
      await webpush.sendNotification(pushSub, payload);
      sent++;
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) {
        // Prenumerationen är död (avinstallerad/utgången) — ta bort den i sheetet
        await fetch(APPS_SCRIPT_URL, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify({ action: "unsubscribe", id: sub.id }),
        }).catch(() => {});
        removed++;
      } else {
        console.error(`Kunde inte skicka till ${sub.id}:`, err.statusCode || err.message);
      }
    }
  }

  state.lastSentDate = today;
  saveState(state);
  console.log(`[${today}] Skickat till ${sent} enhet(er)${removed ? `, rensade ${removed} inaktiv(a)` : ""}. ${expiring.length} vara/varor gick ut snart.`);
}

main().catch(err => { console.error(err); process.exit(1); });
