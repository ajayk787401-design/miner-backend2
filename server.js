const express = require("express");
const cors = require("cors");

const app = express();
app.use(cors());
app.use(express.json());

const ADMIN_PIN = process.env.ADMIN_PIN || "admin2027";
const BOT_TOKEN = process.env.BOT_TOKEN || "";

const PLANS = {
  bronze: { id: "bronze", name: "Bronze Miner", priceInr: 29, coins: 600, pph: 250, tap: 1, days: 15 },
  silver: { id: "silver", name: "Silver Rig", priceInr: 79, coins: 1800, pph: 600, tap: 2, days: 30 },
  gold: { id: "gold", name: "Gold Turbo", priceInr: 149, coins: 4000, pph: 1200, tap: 3, days: 30 },
  platinum: { id: "platinum", name: "Platinum Pro", priceInr: 249, coins: 7500, pph: 2500, tap: 5, days: 30 },
  diamond: { id: "diamond", name: "Diamond VIP", priceInr: 499, coins: 18000, pph: 6000, tap: 10, days: 30 }
};

const users = new Map();
const deposits = [];
const withdrawals = [];
let depSeq = 1;
let wdSeq = 1;

function calcLevel(u) {
  const score = Math.floor(u.coins / 1000) + u.rig_lv + u.tap_lv + u.invites * 2;
  return Math.max(1, 1 + Math.floor(score / 3));
}

function getOrCreateUser(id, username = "Miner", refBy = null) {
  const uid = String(id);
  if (!users.has(uid)) {
    const newUser = {
      telegram_id: uid,
      username,
      coins: 100,
      energy: 100,
      max_energy: 100,
      level: 1,
      profit_per_hour: 60, // Base auto-mining +60/hr for everyone
      tap_power: 1,
      inr_balance: 0,
      plan_name: "Free",
      rig_lv: 1,
      tap_lv: 1,
      energy_lv: 1,
      invites: 0,
      referred_by: null,
      daily_claimed_date: null,
      claimed_tasks: {},
      last_sync: Date.now()
    };
    users.set(uid, newUser);

    // Credit referrer if valid and different user
    const cleanRef = refBy ? String(refBy).replace(/^ref_/i, "").trim() : "";
    if (cleanRef && cleanRef !== uid && users.has(cleanRef)) {
      const inviter = users.get(cleanRef);
      inviter.invites += 1;
      inviter.coins += 500;
      inviter.level = calcLevel(inviter);
      newUser.referred_by = cleanRef;
      newUser.coins += 200; // Joining bonus via invite
    }
  }

  const u = users.get(uid);
  if (username && username !== "Miner") u.username = username;

  // Apply offline/elapsed auto-mining & energy regen
  const now = Date.now();
  const elapsedSec = Math.max(0, (now - u.last_sync) / 1000);
  if (elapsedSec > 0) {
    const autoCoins = (u.profit_per_hour / 3600) * elapsedSec;
    u.coins += autoCoins;
    u.energy = Math.min(u.max_energy, u.energy + elapsedSec * 0.5);
    u.last_sync = now;
  }
  u.level = calcLevel(u);
  return u;
}

app.get("/", (_req, res) => {
  res.json({ ok: true, service: "miner-backend2", status: "running" });
});

app.post("/api/state", (req, res) => {
  const { telegram_id, username, ref } = req.body || {};
  if (!telegram_id) return res.status(400).json({ ok: false, message: "Missing telegram_id" });
  const user = getOrCreateUser(telegram_id, username, ref);
  res.json({ ok: true, user });
});

app.post("/api/tap", (req, res) => {
  const { telegram_id, username } = req.body || {};
  const user = getOrCreateUser(telegram_id, username);
  if (user.energy < user.tap_power) {
    return res.json({ ok: false, message: "Energy low!", user });
  }
  user.coins += user.tap_power;
  user.energy -= user.tap_power;
  user.level = calcLevel(user);
  res.json({ ok: true, user });
});

app.post("/api/claim-daily", (req, res) => {
  const { telegram_id, username } = req.body || {};
  const user = getOrCreateUser(telegram_id, username);
  const today = new Date().toISOString().slice(0, 10);
  if (user.daily_claimed_date === today) {
    return res.json({ ok: false, message: "Daily bonus aaj already claim ho chuka hai.", user });
  }
  user.daily_claimed_date = today;
  user.coins += 200;
  user.level = calcLevel(user);
  res.json({ ok: true, message: "+200 Daily Bonus mil gaya!", user });
});

app.post("/api/claim-task", (req, res) => {
  const { telegram_id, username, taskType } = req.body || {};
  const user = getOrCreateUser(telegram_id, username);
  if (user.claimed_tasks[taskType]) {
    return res.json({ ok: false, message: "Yeh task pehle hi claim ho chuka hai.", user });
  }
  if (taskType === "sponsor") {
    user.coins += 150;
  } else if (taskType === "extra") {
    user.coins += 250;
  } else if (taskType === "milestone") {
    if (user.coins < 500) {
      return res.json({ ok: false, message: "500 coins balance hone par claim hoga.", user });
    }
    user.coins += 300;
  } else {
    return res.json({ ok: false, message: "Invalid task", user });
  }
  user.claimed_tasks[taskType] = true;
  user.level = calcLevel(user);
  res.json({ ok: true, message: "Task reward credit ho gaya!", user });
});

app.post("/api/upgrade", (req, res) => {
  const { telegram_id, username, upgradeType } = req.body || {};
  const user = getOrCreateUser(telegram_id, username);

  if (upgradeType === "rig") {
    const cost = 200 * user.rig_lv;
    if (user.coins < cost) return res.json({ ok: false, message: `Coins kam hain (${cost} chahiye)`, user });
    user.coins -= cost;
    user.rig_lv += 1;
    user.profit_per_hour += 120;
  } else if (upgradeType === "multitap") {
    const cost = 150 * user.tap_lv;
    if (user.coins < cost) return res.json({ ok: false, message: `Coins kam hain (${cost} chahiye)`, user });
    user.coins -= cost;
    user.tap_lv += 1;
    user.tap_power += 1;
  } else if (upgradeType === "energy") {
    const cost = 150 * user.energy_lv;
    if (user.coins < cost) return res.json({ ok: false, message: `Coins kam hain (${cost} chahiye)`, user });
    user.coins -= cost;
    user.energy_lv += 1;
    user.max_energy += 50;
    user.energy = user.max_energy;
  } else if (upgradeType === "level") {
    const cost = 500 * user.level;
    if (user.coins < cost) return res.json({ ok: false, message: `Level up ke liye ${cost} coins chahiye`, user });
    user.coins -= cost;
    user.rig_lv += 1;
    user.tap_lv += 1;
    user.profit_per_hour += 150;
    user.tap_power += 1;
  } else {
    return res.json({ ok: false, message: "Invalid upgrade", user });
  }

  user.level = calcLevel(user);
  res.json({ ok: true, message: `Upgrade successful! Ab Level ${user.level}`, user });
});

app.post("/api/buy-plan", (req, res) => {
  const { telegram_id, username, planId } = req.body || {};
  const user = getOrCreateUser(telegram_id, username);
  const plan = PLANS[planId];
  if (!plan) return res.json({ ok: false, message: "Invalid plan", user });

  if (user.inr_balance < plan.priceInr) {
    return res.json({
      ok: false,
      message: `Wallet mein ₹${plan.priceInr} chahiye (Abhi ₹${user.inr_balance} hai). Wallet tab se deposit karein.`,
      user
    });
  }

  user.inr_balance -= plan.priceInr;
  user.plan_name = plan.name;
  user.coins += plan.coins;
  user.profit_per_hour += plan.pph;
  user.tap_power += plan.tap;
  user.level = calcLevel(user);

  res.json({ ok: true, message: `${plan.name} (₹${plan.priceInr}) activate ho gaya!`, user });
});

app.post("/api/deposit", (req, res) => {
  const { telegram_id, username, method, currency, amount, tx_ref } = req.body || {};
  if (!telegram_id || !amount || !tx_ref) {
    return res.status(400).json({ ok: false, message: "Amount aur UTR/TXID zaroori hai." });
  }
  getOrCreateUser(telegram_id, username);
  const item = {
    id: depSeq++,
    telegram_id: String(telegram_id),
    username: username || "Miner",
    method: method || "inr",
    currency: currency || "INR",
    amount: Number(amount),
    tx_ref: String(tx_ref).trim(),
    status: "pending",
    created_at: new Date().toISOString()
  };
  deposits.unshift(item);
  res.json({ ok: true, message: `Deposit #${item.id} submit ho gaya. Admin approval ke baad balance add hoga.`, deposit: item });
});

app.post("/api/withdraw", (req, res) => {
  const { telegram_id, username, address, amount } = req.body || {};
  const user = getOrCreateUser(telegram_id, username);

  if (user.invites < 1) {
    return res.json({
      ok: false,
      message: "Withdrawal lene ke liye kam se kam 1 friend ko invite karna zaroori hai!",
      user
    });
  }
  const amt = Number(amount || 0);
  if (!address || amt <= 0) {
    return res.json({ ok: false, message: "Valid wallet address aur amount dalein.", user });
  }
  if (user.coins < amt) {
    return res.json({ ok: false, message: "Itne coins balance mein nahi hain.", user });
  }

  user.coins -= amt;
  const wd = {
    id: wdSeq++,
    telegram_id: String(telegram_id),
    address: String(address).trim(),
    amount: amt,
    status: "pending",
    created_at: new Date().toISOString()
  };
  withdrawals.unshift(wd);
  res.json({ ok: true, message: `Withdrawal #${wd.id} (${amt} coins) submit ho gaya!`, user });
});

app.post("/api/admin/deposits", (req, res) => {
  const { pin } = req.body || {};
  if (pin !== ADMIN_PIN) return res.status(401).json({ ok: false, message: "Invalid Admin PIN" });
  res.json({ ok: true, deposits, withdrawals });
});

app.post("/api/admin/approve-deposit", (req, res) => {
  const { pin, depositId, creditInr } = req.body || {};
  if (pin !== ADMIN_PIN) return res.status(401).json({ ok: false, message: "Invalid Admin PIN" });
  const dep = deposits.find((d) => d.id === Number(depositId));
  if (!dep) return res.status(404).json({ ok: false, message: "Deposit not found" });
  if (dep.status === "approved") return res.json({ ok: false, message: "Already approved" });

  const credit = Number(creditInr || dep.amount || 0);
  dep.status = "approved";
  const user = getOrCreateUser(dep.telegram_id, dep.username);
  user.inr_balance += credit;

  res.json({ ok: true, message: `Deposit #${dep.id} approved! ₹${credit} user wallet mein add ho gaya.` });
});

// Telegram webhook / start link support so any user clicking invite link joins easily
app.post("/telegram-webhook", async (req, res) => {
  try {
    const msg = req.body?.message;
    if (msg && msg.text && msg.from && BOT_TOKEN) {
      const chatId = msg.chat.id;
      const text = msg.text.trim();
      const parts = text.split(" ");
      const startParam = parts[1] || "";
      getOrCreateUser(msg.from.id, msg.from.first_name || "Miner", startParam);

      const webAppUrl = startParam
        ? `https://ajayk787401-design.github.io/miner-frontend/?ref=${encodeURIComponent(startParam)}`
        : `https://ajayk787401-design.github.io/miner-frontend/`;

      await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text: "Welcome to Crypto2027 Auto-Miner! Neeche button dabakar mining aur rewards start karein:",
          reply_markup: {
            inline_keyboard: [[{ text: "Open Mining App", web_app: { url: webAppUrl } }]]
          }
        })
      });
    }
  } catch (_) {}
  res.sendStatus(200);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
