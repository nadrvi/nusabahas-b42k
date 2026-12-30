import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { pool } from './db.js';

type EntrySeed = {
  langCode: string;
  text_daerah: string;
  text_indonesia: string;
  type: 'kata' | 'frasa' | 'kalimat' | 'cerita';
  status: 'draft' | 'pending' | 'validated' | 'rejected';
  example?: string | null;
  source?: string | null;
  validator_note?: string | null;
  creatorEmail: string;
};

async function seed() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    console.log('Memulai seeding database NusaBahasa...');

    // 1. USERS (idempotent by email; tidak menyentuh user id=1 yang sudah ada)
    const demoPasswordHash = await bcrypt.hash('password123', 12);
    const userSeeds = [
      { name: 'Moderator', email: 'moderator@nusabahasa.id', role: 'moderator' },
      { name: 'Admin', email: 'admin@nusabahasa.id', role: 'admin' },
      { name: 'Dewi Lestari', email: 'dewi.lestari@nusabahasa.id', role: 'user' },
      { name: 'Budi Santoso', email: 'budi.santoso@nusabahasa.id', role: 'user' },
    ];

    for (const u of userSeeds) {
      await client.query(
        `INSERT INTO users (name, email, password_hash, role, status)
         VALUES ($1, $2, $3, $4, 'active')
         ON CONFLICT (email) DO NOTHING`,
        [u.name, u.email, demoPasswordHash, u.role]
      );
    }

    const usersRes = await client.query(`SELECT id, email, role FROM users`);
    const userByEmail = new Map<string, number>();
    for (const r of usersRes.rows) {
      userByEmail.set(r.email, r.id);
    }
    const existingPrimaryUserId = usersRes.rows.find((r) => r.id === 1)?.id ?? usersRes.rows[0].id;
    const primaryUserEmail =
      usersRes.rows.find((r) => r.id === existingPrimaryUserId)?.email ?? 'dewi.lestari@nusabahasa.id';
    const moderatorId = userByEmail.get('moderator@nusabahasa.id') ?? existingPrimaryUserId;
    const adminId = userByEmail.get('admin@nusabahasa.id') ?? moderatorId;
    const dewiId = userByEmail.get('dewi.lestari@nusabahasa.id') ?? existingPrimaryUserId;
    const budiId = userByEmail.get('budi.santoso@nusabahasa.id') ?? existingPrimaryUserId;

    // 2. LANGUAGES (idempotent by code; menjaga jv id=1)
    const langSeeds = [
      { code: 'jv', name: 'Bahasa Jawa', dialect: 'Ngoko / Krama' },
      { code: 'su', name: 'Bahasa Sunda', dialect: 'Loma / Lemes' },
      { code: 'ban', name: 'Bahasa Bali', dialect: 'Alus / Andap' },
      { code: 'min', name: 'Bahasa Minangkabau', dialect: 'Padang / Agam' },
      { code: 'bug', name: 'Bahasa Bugis', dialect: 'Bone / Wajo' },
      { code: 'btk', name: 'Bahasa Batak Toba', dialect: 'Toba' },
      { code: 'mak', name: 'Bahasa Makassar', dialect: 'Lakiung / Gowa' },
      { code: 'sas', name: 'Bahasa Sasak', dialect: 'Lombok Tengah' },
      { code: 'mad', name: 'Bahasa Madura', dialect: 'Pamekasan / Sumenep' },
    ];

    for (const l of langSeeds) {
      await client.query(
        `INSERT INTO languages (code, name, dialect, active)
         VALUES ($1, $2, $3, TRUE)
         ON CONFLICT (code) DO NOTHING`,
        [l.code, l.name, l.dialect]
      );
    }

    const langsRes = await client.query(`SELECT id, code FROM languages`);
    const langIdByCode = new Map<string, number>();
    for (const r of langsRes.rows) {
      langIdByCode.set(r.code, r.id);
    }

    // 3. ENTRIES (idempotent by language_id + text_daerah)
    const entrySeeds: EntrySeed[] = [
      // --- Bahasa Jawa (jv) ---
      {
        langCode: 'jv',
        text_daerah: 'Sugeng enjang',
        text_indonesia: 'Selamat pagi',
        type: 'frasa',
        status: 'validated',
        example: 'Sugeng enjang, Pak Guru. Kula sampun siap sinau.',
        source: 'Kamus Dasar Jawa Krama',
        creatorEmail: primaryUserEmail,
      },
      {
        langCode: 'jv',
        text_daerah: 'Matur nuwun',
        text_indonesia: 'Terima kasih',
        type: 'frasa',
        status: 'validated',
        example: 'Matur nuwun sanget atas pitulunganipun.',
        source: 'Kamus Dasar Jawa Krama',
        creatorEmail: primaryUserEmail,
      },
      {
        langCode: 'jv',
        text_daerah: 'Monggo',
        text_indonesia: 'Silakan',
        type: 'kata',
        status: 'validated',
        example: 'Monggo pinarak rumiyin dhateng griya kula.',
        source: 'Percakapan Sehari-hari Yogyakarta',
        creatorEmail: 'dewi.lestari@nusabahasa.id',
      },
      {
        langCode: 'jv',
        text_daerah: 'Sugeng dalu',
        text_indonesia: 'Selamat malam',
        type: 'frasa',
        status: 'validated',
        example: 'Sugeng dalu, mugi-mugi sare kanthi sekeca.',
        source: 'Kamus Dasar Jawa Krama',
        creatorEmail: 'dewi.lestari@nusabahasa.id',
      },
      {
        langCode: 'jv',
        text_daerah: 'Nuwun sewu',
        text_indonesia: 'Permisi / Maaf',
        type: 'frasa',
        status: 'validated',
        example: 'Nuwun sewu, badhe tanglet dhateng pekenipun pundi?',
        source: 'Etika Tutur Jawa',
        creatorEmail: 'budi.santoso@nusabahasa.id',
      },
      {
        langCode: 'jv',
        text_daerah: 'Piye kabare?',
        text_indonesia: 'Bagaimana kabarnya?',
        type: 'kalimat',
        status: 'validated',
        example: 'Halo rek, piye kabare dina iki?',
        source: 'Percakapan Ngoko Sehari-hari',
        creatorEmail: primaryUserEmail,
      },
      {
        langCode: 'jv',
        text_daerah: 'Kula badhe tindak dhateng peken',
        text_indonesia: 'Saya akan pergi ke pasar',
        type: 'kalimat',
        status: 'validated',
        example: 'Enjang punika kula badhe tindak dhateng peken tumbas sayur.',
        source: 'Dialog Pasar Tradisional',
        creatorEmail: 'dewi.lestari@nusabahasa.id',
      },
      {
        langCode: 'jv',
        text_daerah: 'Timun Mas',
        text_indonesia: 'Cerita rakyat tentang gadis pemberani yang lolos dari raksasa Buto Ijo menggunakan empat bungkusan sakti.',
        type: 'cerita',
        status: 'validated',
        example: 'Mbok Srini menehi bungkusan isi wiji timun, dom, uyah, lan terasi marang Timun Mas.',
        source: 'Cerita Rakyat Jawa Tengah',
        creatorEmail: 'budi.santoso@nusabahasa.id',
      },
      {
        langCode: 'jv',
        text_daerah: 'Nyuwun pangapunten',
        text_indonesia: 'Mohon maaf',
        type: 'frasa',
        status: 'pending',
        example: 'Nyuwun pangapunten menawi wonten kalepatan kula.',
        source: 'Kontribusi Komunitas',
        creatorEmail: primaryUserEmail,
      },
      {
        langCode: 'jv',
        text_daerah: 'Sareng-sareng',
        text_indonesia: 'Bersama-sama',
        type: 'kata',
        status: 'pending',
        example: 'Ayo kita resik-resik kampung sareng-sareng.',
        source: 'Kontribusi Komunitas',
        creatorEmail: 'dewi.lestari@nusabahasa.id',
      },
      {
        langCode: 'jv',
        text_daerah: 'Sugeng rawuh',
        text_indonesia: 'Selamat datang',
        type: 'frasa',
        status: 'draft',
        example: 'Sugeng rawuh ing Desa Wisata NusaBahasa.',
        source: 'Draf Pribadi',
        creatorEmail: primaryUserEmail,
      },
      {
        langCode: 'jv',
        text_daerah: 'Turu',
        text_indonesia: 'Tidur',
        type: 'kata',
        status: 'rejected',
        example: 'Aku arep turu.',
        source: 'Kontribusi Komunitas',
        validator_note: 'Sertakan padanan krama (tilem/sare) dan konteks penggunaan agar edukatif.',
        creatorEmail: 'budi.santoso@nusabahasa.id',
      },

      // --- Bahasa Sunda (su) ---
      {
        langCode: 'su',
        text_daerah: 'Wilujeng enjing',
        text_indonesia: 'Selamat pagi',
        type: 'frasa',
        status: 'validated',
        example: 'Wilujeng enjing, kumaha damang sadayana?',
        source: 'Kamus Basa Sunda Lemes',
        creatorEmail: 'dewi.lestari@nusabahasa.id',
      },
      {
        langCode: 'su',
        text_daerah: 'Hatur nuhun',
        text_indonesia: 'Terima kasih',
        type: 'frasa',
        status: 'validated',
        example: 'Hatur nuhun pisan kana bantosanana.',
        source: 'Kamus Basa Sunda Lemes',
        creatorEmail: 'dewi.lestari@nusabahasa.id',
      },
      {
        langCode: 'su',
        text_daerah: 'Kumaha damang?',
        text_indonesia: 'Bagaimana kabarnya?',
        type: 'kalimat',
        status: 'validated',
        example: 'Punten kang, kumaha damang di lembur?',
        source: 'Percakapan Priangan',
        creatorEmail: primaryUserEmail,
      },
      {
        langCode: 'su',
        text_daerah: 'Punten',
        text_indonesia: 'Permisi / Maaf',
        type: 'kata',
        status: 'validated',
        example: 'Punten, ngiring ngalangkung sakedap.',
        source: 'Etika Tutur Sunda',
        creatorEmail: 'budi.santoso@nusabahasa.id',
      },
      {
        langCode: 'su',
        text_daerah: 'Sangkuriang',
        text_indonesia: 'Legenda asal mula Gunung Tangkuban Perahu dari tanah Parahyangan.',
        type: 'cerita',
        status: 'pending',
        example: 'Sangkuriang najong parahu dugi ka nangkub janten gunung.',
        source: 'Cerita Rakyat Jawa Barat',
        creatorEmail: 'dewi.lestari@nusabahasa.id',
      },
      {
        langCode: 'su',
        text_daerah: 'Mangga',
        text_indonesia: 'Silakan',
        type: 'kata',
        status: 'draft',
        example: 'Mangga calik heula di lebet.',
        source: 'Draf Pribadi',
        creatorEmail: primaryUserEmail,
      },

      // --- Bahasa Bali (ban) ---
      {
        langCode: 'ban',
        text_daerah: 'Om Swastyastu',
        text_indonesia: 'Semoga dalam keadaan selamat atas karunia Tuhan (salam pembuka Bali)',
        type: 'frasa',
        status: 'validated',
        example: 'Om Swastyastu, rahajeng rauh ring desa tiang.',
        source: 'Kamus Basa Bali Alus',
        creatorEmail: 'budi.santoso@nusabahasa.id',
      },
      {
        langCode: 'ban',
        text_daerah: 'Suksma',
        text_indonesia: 'Terima kasih',
        type: 'kata',
        status: 'validated',
        example: 'Suksma banget antuk pitulungnyane.',
        source: 'Kamus Basa Bali Alus',
        creatorEmail: 'budi.santoso@nusabahasa.id',
      },
      {
        langCode: 'ban',
        text_daerah: 'Punapi gatra?',
        text_indonesia: 'Bagaimana kabarnya?',
        type: 'kalimat',
        status: 'validated',
        example: 'Punapi gatra, Bli? Dumogi rahayu sareng sami.',
        source: 'Dialog Harian Bali',
        creatorEmail: 'dewi.lestari@nusabahasa.id',
      },
      {
        langCode: 'ban',
        text_daerah: 'Tiang jagi lunga ka peken',
        text_indonesia: 'Saya akan pergi ke pasar',
        type: 'kalimat',
        status: 'validated',
        example: 'Semengan tiang jagi lunga ka peken numbas canang.',
        source: 'Dialog Pasar Ubud',
        creatorEmail: primaryUserEmail,
      },
      {
        langCode: 'ban',
        text_daerah: 'Rahajeng semeng',
        text_indonesia: 'Selamat pagi',
        type: 'frasa',
        status: 'pending',
        example: 'Rahajeng semeng, sampun ngerayunang?',
        source: 'Kontribusi Komunitas',
        creatorEmail: 'budi.santoso@nusabahasa.id',
      },

      // --- Bahasa Minangkabau (min) ---
      {
        langCode: 'min',
        text_daerah: 'Baa kaba?',
        text_indonesia: 'Bagaimana kabar?',
        type: 'kalimat',
        status: 'validated',
        example: 'Assalamualaikum uda, baa kaba kini?',
        source: 'Kamus Minangkabau-Indonesia',
        creatorEmail: 'dewi.lestari@nusabahasa.id',
      },
      {
        langCode: 'min',
        text_daerah: 'Tarimo kasih',
        text_indonesia: 'Terima kasih',
        type: 'frasa',
        status: 'validated',
        example: 'Tarimo kasih banyak atas jamuannyo.',
        source: 'Kamus Minangkabau-Indonesia',
        creatorEmail: primaryUserEmail,
      },
      {
        langCode: 'min',
        text_daerah: 'Rancak bana',
        text_indonesia: 'Bagus sekali / Indah sekali',
        type: 'frasa',
        status: 'validated',
        example: 'Pemandangan di Danau Maninjau rancak bana.',
        source: 'Ungkapan Populer Minang',
        creatorEmail: 'budi.santoso@nusabahasa.id',
      },
      {
        langCode: 'min',
        text_daerah: 'Malin Kundang',
        text_indonesia: 'Kisah rakyat dari pesisir Sumatra Barat tentang anak yang durhaka kepada ibunya.',
        type: 'cerita',
        status: 'validated',
        example: 'Kapa Malin Kundang barubah jadi batu di Pantai Air Manis.',
        source: 'Cerita Rakyat Sumatra Barat',
        creatorEmail: 'dewi.lestari@nusabahasa.id',
      },
      {
        langCode: 'min',
        text_daerah: 'Lai sehat?',
        text_indonesia: 'Apakah sehat?',
        type: 'kalimat',
        status: 'pending',
        example: 'Amak di kampuang lai sehat, Uni?',
        source: 'Kontribusi Komunitas',
        creatorEmail: 'budi.santoso@nusabahasa.id',
      },

      // --- Bahasa Bugis (bug) ---
      {
        langCode: 'bug',
        text_daerah: 'Aga kareba?',
        text_indonesia: 'Apa kabar?',
        type: 'kalimat',
        status: 'validated',
        example: 'Tabek, aga kareba di wanua?',
        source: 'Kamus Bugis-Indonesia',
        creatorEmail: 'budi.santoso@nusabahasa.id',
      },
      {
        langCode: 'bug',
        text_daerah: 'Kurru sumange',
        text_indonesia: 'Terima kasih / Semoga semangat dan berkah selalu menyertai',
        type: 'frasa',
        status: 'validated',
        example: 'Kurru sumange lao ri sininna pappakarajamu.',
        source: 'Budaya Sipakatau Bugis',
        creatorEmail: 'dewi.lestari@nusabahasa.id',
      },
      {
        langCode: 'bug',
        text_daerah: 'Tabe',
        text_indonesia: 'Permisi (ungkapan sopan saat lewat di depan orang lain)',
        type: 'kata',
        status: 'validated',
        example: 'Tabe, melo-ka lalo ri olo-na.',
        source: 'Etika Adat Bugis',
        creatorEmail: primaryUserEmail,
      },
      {
        langCode: 'bug',
        text_daerah: 'Makan',
        text_indonesia: 'Makan',
        type: 'kata',
        status: 'rejected',
        example: 'Mari makan.',
        source: 'Kontribusi Komunitas',
        validator_note: "Teks daerah masih menggunakan Bahasa Indonesia; padanan Bugis yang tepat adalah 'Manre'.",
        creatorEmail: 'budi.santoso@nusabahasa.id',
      },

      // --- Bahasa Batak Toba (btk) ---
      {
        langCode: 'btk',
        text_daerah: 'Horas',
        text_indonesia: 'Salam kesejahteraan / Selamat datang / Apa kabar',
        type: 'kata',
        status: 'validated',
        example: 'Horas ma di hita saluhutna!',
        source: 'Kamus Batak Toba',
        creatorEmail: 'dewi.lestari@nusabahasa.id',
      },
      {
        langCode: 'btk',
        text_daerah: 'Mauliate',
        text_indonesia: 'Terima kasih',
        type: 'kata',
        status: 'validated',
        example: 'Mauliate godang di panogunoguonmuna.',
        source: 'Kamus Batak Toba',
        creatorEmail: primaryUserEmail,
      },
      {
        langCode: 'btk',
        text_daerah: 'Boha do kabarmu?',
        text_indonesia: 'Bagaimana kabarmu?',
        type: 'kalimat',
        status: 'validated',
        example: 'Horas dongan, boha do kabarmu saonari?',
        source: 'Percakapan Harian Tapanuli',
        creatorEmail: 'budi.santoso@nusabahasa.id',
      },
      {
        langCode: 'btk',
        text_daerah: 'Legenda Danau Toba',
        text_indonesia: 'Kisah rakyat asal mula Danau Toba dan Pulau Samosir tentang pentingnya menepati janji.',
        type: 'cerita',
        status: 'validated',
        example: 'Ingkon satia do hita tu padan naung dipasahat.',
        source: 'Cerita Rakyat Sumatra Utara',
        creatorEmail: 'dewi.lestari@nusabahasa.id',
      },

      // --- Bahasa Makassar (mak) ---
      {
        langCode: 'mak',
        text_daerah: 'Aga kareba?',
        text_indonesia: 'Apa kabar?',
        type: 'kalimat',
        status: 'validated',
        example: 'Aga kareba daeng, baji-baji ji?',
        source: 'Kamus Makassar-Indonesia',
        creatorEmail: 'budi.santoso@nusabahasa.id',
      },
      {
        langCode: 'mak',
        text_daerah: 'Tarima kasi',
        text_indonesia: 'Terima kasih',
        type: 'frasa',
        status: 'validated',
        example: 'Tarima kasi dudu ri pappabattunu.',
        source: 'Percakapan Sehari-hari Gowa',
        creatorEmail: 'dewi.lestari@nusabahasa.id',
      },
      {
        langCode: 'mak',
        text_daerah: 'Tabe',
        text_indonesia: 'Permisi (ungkapan hormat)',
        type: 'kata',
        status: 'validated',
        example: 'Tabe daeng, kucini jolo.',
        source: 'Etika Tutur Makassar',
        creatorEmail: primaryUserEmail,
      },
      {
        langCode: 'mak',
        text_daerah: 'Ngai bajik',
        text_indonesia: 'Sangat baik / Indah',
        type: 'frasa',
        status: 'pending',
        example: 'Pemandangan di Pantai Losari ngai bajik.',
        source: 'Kontribusi Komunitas',
        creatorEmail: 'budi.santoso@nusabahasa.id',
      },

      // --- Bahasa Sasak (sas) ---
      {
        langCode: 'sas',
        text_daerah: 'Tampiasih',
        text_indonesia: 'Terima kasih',
        type: 'kata',
        status: 'validated',
        example: 'Tampiasih atas bantuanne.',
        source: 'Kamus Bahasa Sasak',
        creatorEmail: 'dewi.lestari@nusabahasa.id',
      },
      {
        langCode: 'sas',
        text_daerah: 'Berembe kabar?',
        text_indonesia: 'Bagaimana kabar?',
        type: 'kalimat',
        status: 'validated',
        example: 'Berembe kabar side jelo niki?',
        source: 'Percakapan Lombok Tengah',
        creatorEmail: primaryUserEmail,
      },
      {
        langCode: 'sas',
        text_daerah: 'Putri Mandalika',
        text_indonesia: 'Legenda putri bijaksana dari Lombok yang melahirkan tradisi Bau Nyale.',
        type: 'cerita',
        status: 'validated',
        example: 'Tradisi Bau Nyale diperingati setiap tahun di Pantai Kuta Mandalika.',
        source: 'Cerita Rakyat NTB',
        creatorEmail: 'budi.santoso@nusabahasa.id',
      },

      // --- Bahasa Madura (mad) ---
      {
        langCode: 'mad',
        text_daerah: 'Mator sakalangkong',
        text_indonesia: 'Terima kasih banyak',
        type: 'frasa',
        status: 'validated',
        example: 'Mator sakalangkong atas kasokannna.',
        source: 'Kamus Bahasa Madura Halus',
        creatorEmail: 'dewi.lestari@nusabahasa.id',
      },
      {
        langCode: 'mad',
        text_daerah: 'Kadiponapa kabharra?',
        text_indonesia: 'Bagaimana kabarnya?',
        type: 'kalimat',
        status: 'validated',
        example: 'Assalamualaikum, kadiponapa kabharra sampeyan?',
        source: 'Percakapan Sumenep',
        creatorEmail: primaryUserEmail,
      },
      {
        langCode: 'mad',
        text_daerah: 'Saporana',
        text_indonesia: 'Mohon maaf',
        type: 'kata',
        status: 'pending',
        example: 'Saporana kaula terlambat dateng.',
        source: 'Kontribusi Komunitas',
        creatorEmail: 'budi.santoso@nusabahasa.id',
      },
    ];

    const entryIdByKey = new Map<string, number>();
    for (const e of entrySeeds) {
      const langId = langIdByCode.get(e.langCode);
      const creatorId = userByEmail.get(e.creatorEmail) ?? existingPrimaryUserId;
      if (!langId) continue;

      const existing = await client.query(
        `SELECT id FROM entries WHERE language_id = $1 AND text_daerah = $2 LIMIT 1`,
        [langId, e.text_daerah]
      );
      if (existing.rows[0]) {
        entryIdByKey.set(`${e.langCode}:${e.text_daerah}`, existing.rows[0].id);
        continue;
      }

      const inserted = await client.query(
        `INSERT INTO entries
          (language_id, text_daerah, text_indonesia, type, status, example, source, validator_note, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id`,
        [
          langId,
          e.text_daerah,
          e.text_indonesia,
          e.type,
          e.status,
          e.example ?? null,
          e.source ?? null,
          e.validator_note ?? null,
          creatorId,
        ]
      );
      entryIdByKey.set(`${e.langCode}:${e.text_daerah}`, inserted.rows[0].id);
    }

    // 4. MISSIONS (idempotent by title; memastikan mission id=2 Pak Budi ada untuk VillageScene.ts)
    const missionSeeds = [
      {
        langCode: 'jv',
        title: 'Sopan Santun di Pendopo',
        dialog_json: {
          npcName: 'Pak Budi',
          zone: 'Pendopo',
          steps: [
            {
              npcLine: 'Sugeng rawuh ing pendopo! Kalau hendak lewat di depan orang yang lebih tua, ucapkan apa?',
              phrase: 'Nuwun sewu',
              arti: 'Permisi / Maaf',
              instruction: 'Pilih ungkapan sopan santun yang tepat.',
              options: ['Nuwun sewu', 'Piye kabare?', 'Sugeng dalu'],
              correctAnswer: 'Nuwun sewu',
              mode: 'choice',
            },
            {
              npcLine: 'Bagus! Sekarang, bagaimana mempersilakan tamu untuk duduk?',
              phrase: 'Monggo',
              arti: 'Silakan',
              instruction: 'Ketik kata dalam Bahasa Jawa untuk "Silakan".',
              correctAnswer: 'Monggo',
              mode: 'text',
            },
            {
              npcLine: 'Coba ucapkan salam malam dengan sopan.',
              phrase: 'Sugeng dalu',
              arti: 'Selamat malam',
              instruction: 'Rekam pelafalan "Sugeng dalu".',
              correctAnswer: 'Sugeng dalu',
              mode: 'voice',
            },
          ],
        },
      },
      {
        langCode: 'su',
        title: 'Silaturahmi di Bale Warga',
        dialog_json: {
          npcName: 'Kang Asep',
          zone: 'Bale',
          steps: [
            {
              npcLine: 'Wilujeng enjing! Bagaimana menyapa kabar dengan halus dalam Bahasa Sunda?',
              phrase: 'Kumaha damang?',
              arti: 'Bagaimana kabarnya?',
              instruction: 'Pilih sapaan kabar yang tepat.',
              options: ['Kumaha damang?', 'Hatur nuhun', 'Punten'],
              correctAnswer: 'Kumaha damang?',
              mode: 'choice',
            },
            {
              npcLine: 'Kalau berterima kasih atas hidangan teh hangat?',
              phrase: 'Hatur nuhun',
              arti: 'Terima kasih',
              instruction: 'Ketik frasa terima kasih Bahasa Sunda.',
              correctAnswer: 'Hatur nuhun',
              mode: 'text',
            },
          ],
        },
      },
      {
        langCode: 'ban',
        title: 'Menyapa di Banjar',
        dialog_json: {
          npcName: 'Bli Wayan',
          zone: 'Banjar',
          steps: [
            {
              npcLine: 'Om Swastyastu! Apa arti kata "Suksma" dalam Bahasa Bali?',
              phrase: 'Suksma',
              arti: 'Terima kasih',
              instruction: 'Pilih terjemahan yang benar.',
              options: ['Terima kasih', 'Selamat datang', 'Permisi'],
              correctAnswer: 'Terima kasih',
              mode: 'choice',
            },
            {
              npcLine: 'Bagaimana menanyakan kabar dalam Bahasa Bali alus?',
              phrase: 'Punapi gatra?',
              arti: 'Bagaimana kabarnya?',
              instruction: 'Ketik frasa "Bagaimana kabarnya?" dalam Bahasa Bali.',
              correctAnswer: 'Punapi gatra?',
              mode: 'text',
            },
          ],
        },
      },
      {
        langCode: 'min',
        title: 'Bercakap di Lapau',
        dialog_json: {
          npcName: 'Uni Sari',
          zone: 'Lapau',
          steps: [
            {
              npcLine: 'Baa kaba? Kalimat apa yang baru saja Uni ucapkan?',
              phrase: 'Baa kaba?',
              arti: 'Bagaimana kabar?',
              instruction: 'Pilih arti yang paling tepat.',
              options: ['Bagaimana kabar?', 'Bagus sekali', 'Terima kasih'],
              correctAnswer: 'Bagaimana kabar?',
              mode: 'choice',
            },
            {
              npcLine: 'Kalau mau memuji masakan rendang yang sangat enak/bagus?',
              phrase: 'Rancak bana',
              arti: 'Bagus sekali',
              instruction: 'Ketik ungkapan pujian khas Minang.',
              correctAnswer: 'Rancak bana',
              mode: 'text',
            },
          ],
        },
      },
      {
        langCode: 'bug',
        title: 'Salam Adat di Rumah Panggung',
        dialog_json: {
          npcName: 'Daeng Rappe',
          zone: 'Bola',
          steps: [
            {
              npcLine: 'Tabe! Kalau lewat di depan orang tua dalam budaya Bugis, kata apa yang diucapkan?',
              phrase: 'Tabe',
              arti: 'Permisi',
              instruction: 'Pilih ungkapan hormat yang tepat.',
              options: ['Tabe', 'Aga kareba?', 'Manre'],
              correctAnswer: 'Tabe',
              mode: 'choice',
            },
            {
              npcLine: 'Bagaimana mengucapkan terima kasih penuh doa dalam Bahasa Bugis?',
              phrase: 'Kurru sumange',
              arti: 'Terima kasih',
              instruction: 'Ketik frasa terima kasih Bahasa Bugis.',
              correctAnswer: 'Kurru sumange',
              mode: 'text',
            },
          ],
        },
      },
      {
        langCode: 'btk',
        title: 'Sapaan Hangat di Sopo',
        dialog_json: {
          npcName: 'Tulang Poltak',
          zone: 'Sopo',
          steps: [
            {
              npcLine: 'Horas! Apa salam khas masyarakat Batak Toba?',
              phrase: 'Horas',
              arti: 'Salam kesejahteraan / Selamat datang',
              instruction: 'Pilih arti sapaan "Horas".',
              options: ['Salam kesejahteraan', 'Mohon maaf', 'Sampai jumpa'],
              correctAnswer: 'Salam kesejahteraan',
              mode: 'choice',
            },
            {
              npcLine: 'Kalau mau mengucapkan terima kasih dalam Bahasa Batak Toba?',
              phrase: 'Mauliate',
              arti: 'Terima kasih',
              instruction: 'Ketik kata terima kasih Bahasa Batak Toba.',
              correctAnswer: 'Mauliate',
              mode: 'text',
            },
          ],
        },
      },
      {
        langCode: 'mak',
        title: 'Bertamu di Balla Lompoa',
        dialog_json: {
          npcName: 'Karaeng Amir',
          zone: 'Balla',
          steps: [
            {
              npcLine: 'Aga kareba? Bagaimana menjawab salam terima kasih dalam Bahasa Makassar?',
              phrase: 'Tarima kasi',
              arti: 'Terima kasih',
              instruction: 'Pilih frasa terima kasih Bahasa Makassar.',
              options: ['Tarima kasi', 'Tabe', 'Aga kareba?'],
              correctAnswer: 'Tarima kasi',
              mode: 'choice',
            },
            {
              npcLine: 'Coba ucapkan ungkapan permisi yang sopan di Makassar.',
              phrase: 'Tabe',
              arti: 'Permisi',
              instruction: 'Ketik kata permisi dalam Bahasa Makassar.',
              correctAnswer: 'Tabe',
              mode: 'text',
            },
          ],
        },
      },
      {
        langCode: 'sas',
        title: 'Bertegur Sapa di Berugak',
        dialog_json: {
          npcName: 'Inaq Sari',
          zone: 'Berugak',
          steps: [
            {
              npcLine: 'Berembe kabar? Apa arti kata "Tampiasih" dalam Bahasa Sasak?',
              phrase: 'Tampiasih',
              arti: 'Terima kasih',
              instruction: 'Pilih terjemahan yang benar.',
              options: ['Terima kasih', 'Selamat pagi', 'Permisi'],
              correctAnswer: 'Terima kasih',
              mode: 'choice',
            },
            {
              npcLine: 'Ketik ungkapan terima kasih khas Sasak.',
              phrase: 'Tampiasih',
              arti: 'Terima kasih',
              instruction: 'Ketik "Tampiasih".',
              correctAnswer: 'Tampiasih',
              mode: 'text',
            },
          ],
        },
      },
    ];

    for (const m of missionSeeds) {
      const langId = langIdByCode.get(m.langCode);
      if (!langId) continue;
      const existing = await client.query(`SELECT id FROM missions WHERE title = $1 LIMIT 1`, [m.title]);
      if (!existing.rows[0]) {
        await client.query(
          `INSERT INTO missions (language_id, title, dialog_json, is_active)
           VALUES ($1, $2, $3::jsonb, TRUE)`,
          [langId, m.title, JSON.stringify(m.dialog_json)]
        );
      }
    }

    // 5. QUIZ PROGRESS (hanya jika tabel masih kosong agar idempotent)
    const quizCountRes = await client.query(`SELECT COUNT(*)::int AS c FROM quiz_progress`);
    if (quizCountRes.rows[0].c === 0) {
      const jvSugeng = entryIdByKey.get('jv:Sugeng enjang');
      const jvMatur = entryIdByKey.get('jv:Matur nuwun');
      const jvMonggo = entryIdByKey.get('jv:Monggo');
      const suWilujeng = entryIdByKey.get('su:Wilujeng enjing');
      const banSuksma = entryIdByKey.get('ban:Suksma');
      const minRancak = entryIdByKey.get('min:Rancak bana');

      const progressSeeds = [
        {
          userId: existingPrimaryUserId,
          entryId: jvSugeng,
          score: 100,
          streak_data: {
            streak: 3,
            lesson_completed: true,
            xp: 45,
            hearts: 5,
            completed_nodes: ['sapaan-1', 'sapaan-2'],
          },
        },
        {
          userId: existingPrimaryUserId,
          entryId: jvMatur,
          score: 90,
          streak_data: {
            streak: 4,
            lesson_completed: true,
            xp: 60,
            hearts: 5,
            completed_nodes: ['sapaan-1', 'sapaan-2', 'sapaan-3'],
          },
        },
        {
          userId: existingPrimaryUserId,
          entryId: suWilujeng,
          score: 80,
          streak_data: {
            streak: 1,
            lesson_completed: true,
            xp: 75,
            hearts: 4,
            completed_nodes: ['sapaan-1'],
          },
        },
        {
          userId: dewiId,
          entryId: jvMonggo,
          score: 95,
          streak_data: {
            streak: 5,
            lesson_completed: true,
            xp: 120,
            hearts: 5,
            completed_nodes: ['sapaan-1', 'sapaan-2', 'sapaan-3', 'sapaan-4'],
          },
        },
        {
          userId: dewiId,
          entryId: banSuksma,
          score: 85,
          streak_data: {
            streak: 2,
            lesson_completed: true,
            xp: 135,
            hearts: 5,
            completed_nodes: ['sapaan-1', 'sapaan-2'],
          },
        },
        {
          userId: budiId,
          entryId: minRancak,
          score: 70,
          streak_data: {
            streak: 1,
            lesson_completed: false,
            xp: 15,
            hearts: 3,
            completed_nodes: ['sapaan-1'],
          },
        },
      ];

      for (const p of progressSeeds) {
        if (!p.entryId) continue;
        await client.query(
          `INSERT INTO quiz_progress (user_id, entry_id, score, streak_data)
           VALUES ($1, $2, $3, $4::jsonb)`,
          [p.userId, p.entryId, p.score, JSON.stringify(p.streak_data)]
        );
      }
    }

    // 6. AUDIT LOGS (hanya jika tabel masih kosong agar idempotent)
    const auditCountRes = await client.query(`SELECT COUNT(*)::int AS c FROM audit_logs`);
    if (auditCountRes.rows[0].c === 0) {
      const auditSeeds = [
        {
          actorId: moderatorId,
          entryKey: 'jv:Sugeng enjang',
          old_status: 'pending',
          new_status: 'validated',
          note: 'Ejaan dan terjemahan sesuai kaidah Bahasa Jawa Krama.',
        },
        {
          actorId: moderatorId,
          entryKey: 'jv:Matur nuwun',
          old_status: 'pending',
          new_status: 'validated',
          note: 'Frasa dasar terverifikasi.',
        },
        {
          actorId: adminId,
          entryKey: 'jv:Timun Mas',
          old_status: 'pending',
          new_status: 'validated',
          note: 'Ringkasan cerita rakyat akurat dan ramah pembaca.',
        },
        {
          actorId: moderatorId,
          entryKey: 'jv:Turu',
          old_status: 'pending',
          new_status: 'rejected',
          note: 'Sertakan padanan krama (tilem/sare) dan konteks penggunaan agar edukatif.',
        },
        {
          actorId: moderatorId,
          entryKey: 'bug:Makan',
          old_status: 'pending',
          new_status: 'rejected',
          note: "Teks daerah masih menggunakan Bahasa Indonesia; padanan Bugis yang tepat adalah 'Manre'.",
        },
      ];

      for (const a of auditSeeds) {
        const entryId = entryIdByKey.get(a.entryKey);
        if (!entryId) continue;
        await client.query(
          `INSERT INTO audit_logs (actor_id, entry_id, old_status, new_status, note)
           VALUES ($1, $2, $3, $4, $5)`,
          [a.actorId, entryId, a.old_status, a.new_status, a.note]
        );
      }
    }

    await client.query('COMMIT');
    console.log('Seeding selesai! Ringkasan jumlah baris:');

    const summaryTables = [
      'users',
      'languages',
      'entries',
      'missions',
      'quiz_progress',
      'audit_logs',
      'audio_files',
      'refresh_tokens',
    ];
    for (const t of summaryTables) {
      const cnt = await pool.query(`SELECT COUNT(*)::int AS c FROM "${t}"`);
      console.log(`  - ${t}: ${cnt.rows[0].c} rows`);
    }

    const missionsCheck = await pool.query(
      `SELECT id, language_id, title, dialog_json->>'npcName' AS npc, dialog_json->>'zone' AS zone FROM missions ORDER BY id`
    );
    console.log('\nDaftar missions:');
    for (const m of missionsCheck.rows) {
      console.log(`  id=${m.id} [lang=${m.language_id}] ${m.title} (${m.npc} - ${m.zone})`);
    }
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Seeding gagal, transaksi di-rollback:', err);
    process.exit(1);
  } finally {
    client.release();
    await pool.end();
  }
}

seed();
