const express = require('express');
const cors    = require('cors');
const crypto  = require('crypto');

const app  = express();
const PORT = process.env.PORT || 3000;

const TELEGRAM_BOT_TOKEN = process.env.BOT_TOKEN;
const TELEGRAM_CHAT_ID   = process.env.CHAT_ID;
const ADMIN_SECRET       = process.env.ADMIN_SECRET || 'admin123'; // admin panel paroli

if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) {
    console.error('❌ BOT_TOKEN va CHAT_ID environment variable larini o\'rnating!');
    process.exit(1);
}

app.use(cors({ origin: '*' }));
app.use(express.json());

// ─── Ma'lumotlar (xotirada saqlanadi) ─────────────────────────────────────────
// Ishlab chiqishda xotirada, production da Redis/DB ga o'tkazish tavsiya etiladi
//
// codes = {
//   "ABC123": {
//     code: "ABC123",
//     durationHours: 2,        // necha soat amal qiladi
//     usedAt: null,            // birinchi ishlatilgan vaqt (Date)
//     expiresAt: null,         // tugash vaqti (Date)
//     usedBy: null,            // foydalanuvchi ismi
//     createdAt: Date,
//     note: "Ali uchun"
//   }
// }

const codes = {};

// ─── Yordamchi funksiyalar ────────────────────────────────────────────────────
function generateCode(length = 8) {
    return crypto.randomBytes(length).toString('hex').toUpperCase().slice(0, length);
}

function isAdminAuth(req) {
    const secret = req.headers['x-admin-secret'];
    return secret === ADMIN_SECRET;
}

async function sendTelegram(text) {
    try {
        await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: TELEGRAM_CHAT_ID, text, parse_mode: 'Markdown' })
        });
    } catch (e) {
        console.error('Telegram xatosi:', e.message);
    }
}

// ─── FOYDALANUVCHI ENDPOINTLARI ───────────────────────────────────────────────

// Parolni tekshirish va sessiya boshlash
app.post('/api/verify', (req, res) => {
    const { code, userName } = req.body;
    if (!code || !userName) return res.status(400).json({ error: 'code va userName kerak' });

    const entry = codes[code.toUpperCase()];

    if (!entry) {
        return res.status(401).json({ error: 'Parol noto\'g\'ri' });
    }

    const now = new Date();

    // Agar allaqachon ishlatilgan bo'lsa — muddatini tekshir
    if (entry.usedAt) {
        if (now > new Date(entry.expiresAt)) {
            return res.status(403).json({
                error: 'Muddati tugagan',
                expiredAt: entry.expiresAt,
                usedBy: entry.usedBy
            });
        }
        // Hali amal qiladi — sessiyani davom ettir
        return res.json({
            success: true,
            expiresAt: entry.expiresAt,
            remainingMs: new Date(entry.expiresAt) - now,
            message: 'Sessiya davom etmoqda'
        });
    }

    // Birinchi marta ishlatilmoqda — timerni boshlash
    entry.usedAt   = now;
    entry.usedBy   = userName;
    entry.expiresAt = new Date(now.getTime() + entry.durationHours * 60 * 60 * 1000);

    sendTelegram(
`🔑 *YANGI KIRISH*

👤 Foydalanuvchi: ${userName}
🎫 Parol: \`${code}\`
⏱ Muddat: ${entry.durationHours} soat
🕐 Boshlanish: ${now.toLocaleString('uz-UZ', { timeZone: 'Asia/Tashkent' })}
🔚 Tugash: ${entry.expiresAt.toLocaleString('uz-UZ', { timeZone: 'Asia/Tashkent' })}`
    );

    return res.json({
        success: true,
        expiresAt: entry.expiresAt,
        remainingMs: entry.durationHours * 60 * 60 * 1000,
        message: `${entry.durationHours} soatlik kirish berildi`
    });
});

// Muddat qolganini tekshirish
app.post('/api/check', (req, res) => {
    const { code } = req.body;
    if (!code) return res.status(400).json({ error: 'code kerak' });

    const entry = codes[code.toUpperCase()];
    if (!entry) return res.status(401).json({ error: 'Parol noto\'g\'ri' });
    if (!entry.usedAt) return res.json({ active: false, notUsedYet: true });

    const now = new Date();
    const expired = now > new Date(entry.expiresAt);

    return res.json({
        active: !expired,
        expiresAt: entry.expiresAt,
        remainingMs: expired ? 0 : new Date(entry.expiresAt) - now,
        usedBy: entry.usedBy
    });
});

// Natijani yuborish (faqat aktiv parol bilan)
app.post('/api/result', async (req, res) => {
    const { code, userName, phase, score, total, passed } = req.body;

    // Parolni tekshir
    const entry = codes[code?.toUpperCase()];
    if (!entry || !entry.usedAt || new Date() > new Date(entry.expiresAt)) {
        return res.status(403).json({ error: 'Kirish huquqi yo\'q' });
    }

    const status = passed ? "O'tdi ✅" : "Yiqildi ❌";
    const emoji  = passed ? "🎉" : "⚠️";
    const now    = new Date().toLocaleString('uz-UZ', { timeZone: 'Asia/Tashkent' });

    const message =
`${emoji} *ACADEMIC MASTER — NATIJA*

👤 Talaba : ${userName}
📚 Bosqich : ${phase}
✅ To'g'ri : ${score}/${total}
🏁 Holat   : ${status}
🕐 Vaqt    : ${now}`;

    await sendTelegram(message);
    return res.json({ success: true });
});

// ─── ADMIN ENDPOINTLARI ───────────────────────────────────────────────────────

// Yangi parol yaratish
app.post('/api/admin/create', (req, res) => {
    if (!isAdminAuth(req)) return res.status(401).json({ error: 'Admin paroli noto\'g\'ri' });

    const { durationHours = 2, note = '', customCode } = req.body;
    const code = customCode ? customCode.toUpperCase() : generateCode();

    if (codes[code]) return res.status(409).json({ error: 'Bu parol allaqachon mavjud' });

    codes[code] = {
        code,
        durationHours: Number(durationHours),
        usedAt: null,
        expiresAt: null,
        usedBy: null,
        createdAt: new Date(),
        note
    };

    sendTelegram(`🆕 *YANGI PAROL YARATILDI*\n\n🎫 Parol: \`${code}\`\n⏱ Muddat: ${durationHours} soat\n📝 Izoh: ${note || '—'}`);

    return res.json({ success: true, code, durationHours });
});

// Barcha parollarni ko'rish
app.get('/api/admin/codes', (req, res) => {
    if (!isAdminAuth(req)) return res.status(401).json({ error: 'Admin paroli noto\'g\'ri' });

    const now = new Date();
    const list = Object.values(codes).map(e => ({
        code: e.code,
        durationHours: e.durationHours,
        note: e.note,
        usedBy: e.usedBy,
        usedAt: e.usedAt,
        expiresAt: e.expiresAt,
        createdAt: e.createdAt,
        status: !e.usedAt ? 'Ishlatilmagan' :
                now > new Date(e.expiresAt) ? 'Muddati tugagan' : 'Aktiv'
    }));

    return res.json({ total: list.length, codes: list });
});

// Parolni o'chirish
app.delete('/api/admin/codes/:code', (req, res) => {
    if (!isAdminAuth(req)) return res.status(401).json({ error: 'Admin paroli noto\'g\'ri' });

    const code = req.params.code.toUpperCase();
    if (!codes[code]) return res.status(404).json({ error: 'Parol topilmadi' });

    delete codes[code];
    return res.json({ success: true, message: `${code} o'chirildi` });
});

// Parolga qo'shimcha vaqt berish
app.post('/api/admin/extend/:code', (req, res) => {
    if (!isAdminAuth(req)) return res.status(401).json({ error: 'Admin paroli noto\'g\'ri' });

    const code  = req.params.code.toUpperCase();
    const entry = codes[code];
    if (!entry) return res.status(404).json({ error: 'Parol topilmadi' });

    const { hours = 2 } = req.body;

    if (entry.expiresAt) {
        entry.expiresAt = new Date(new Date(entry.expiresAt).getTime() + hours * 60 * 60 * 1000);
    } else {
        // Hali ishlatilmagan — durationni oshir
        entry.durationHours += Number(hours);
    }

    sendTelegram(`⏳ *MUDDAT UZAYTIRILDI*\n\n🎫 Parol: \`${code}\`\n➕ Qo'shildi: ${hours} soat\n👤 Foydalanuvchi: ${entry.usedBy || '—'}`);

    return res.json({ success: true, code, newExpiry: entry.expiresAt, newDuration: entry.durationHours });
});

// Health check
app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', activeCodes: Object.keys(codes).length });
});

app.listen(PORT, () => {
    console.log(`✅ Server ishga tushdi: http://localhost:${PORT}`);
});
