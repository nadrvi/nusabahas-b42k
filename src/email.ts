import nodemailer from 'nodemailer';

/**
 * Pengirim email verifikasi NusaBahasa.
 *
 * Prioritas provider:
 * 1. SMTP (Gmail App Password / Brevo / dll.) — GRATIS & bisa kirim ke SEMUA email
 *    (Gmail, Yahoo, Outlook, dll.) TANPA perlu beli/verifikasi domain sendiri.
 *      SMTP_HOST=smtp.gmail.com   (default)
 *      SMTP_PORT=465              (default SSL)
 *      SMTP_USER=emailkamu@gmail.com
 *      SMTP_PASS=16_digit_app_password_google
 *      EMAIL_FROM="NusaBahasa <emailkamu@gmail.com>"
 *
 * 2. Resend HTTP API (jika sudah verifikasi domain sendiri):
 *      RESEND_API_KEY=re_xxxxxxxxxxxx
 *      EMAIL_FROM="NusaBahasa <noreply@domain-kamu.com>"
 *
 * 3. Dev log lokal (hanya jika NODE_ENV !== 'production' dan tidak ada provider).
 */
export async function sendVerificationEmail(params: {
  to: string;
  name: string;
  code: string;
  expiresMinutes: number;
}): Promise<{ delivered: boolean; provider: 'smtp' | 'resend' | 'dev-log' }> {
  const safeName = params.name.replace(/[<>&"']/g, (ch) => {
    const map: Record<string, string> = {
      '<': '&lt;',
      '>': '&gt;',
      '&': '&amp;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return map[ch] || ch;
  });

  const subject = `${params.code} — Kode Verifikasi Email NusaBahasa`;
  const text = `Halo ${params.name},\n\nKode verifikasi email NusaBahasa Anda: ${params.code}\nBerlaku selama ${params.expiresMinutes} menit.\n\nJangan bagikan kode ini kepada siapa pun.`;
  const html = `
    <div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;background:#fbf7f0;border:1px solid #e5d3b7;border-radius:16px;color:#261d17;">
      <div style="height:4px;background:linear-gradient(90deg,#8f3d24,#d8a23f,#0f5c4d);border-radius:99px;margin-bottom:20px;"></div>
      <h2 style="margin:0 0 8px;color:#0f5c4d;font-size:22px;">Verifikasi Email NusaBahasa</h2>
      <p style="margin:0 0 16px;font-size:14px;line-height:1.5;">
        Halo <strong>${safeName}</strong>, masukkan kode verifikasi 6 digit berikut untuk mengaktifkan akun Anda:
      </p>
      <div style="text-align:center;margin:20px 0;padding:16px;background:#ffffff;border:1px solid #d8a23f;border-radius:12px;">
        <span style="font-size:32px;font-weight:700;letter-spacing:8px;color:#0f5c4d;">${params.code}</span>
      </div>
      <p style="margin:0 0 8px;font-size:12px;color:#766356;">
        Kode berlaku selama <strong>${params.expiresMinutes} menit</strong>. Jangan bagikan kode ini kepada siapa pun.
      </p>
      <p style="margin:0;font-size:12px;color:#9b8778;">
        Jika Anda tidak merasa mendaftar di NusaBahasa, abaikan email ini.
      </p>
    </div>
  `;

  // 1. SMTP (Gmail App Password — kirim ke semua email tanpa beli domain)
  const smtpUser = process.env.SMTP_USER?.trim();
  const smtpPass = process.env.SMTP_PASS?.trim().replace(/\s+/g, '');
  if (smtpUser && smtpPass) {
    const host = process.env.SMTP_HOST?.trim() || 'smtp.gmail.com';
    const port = Number(process.env.SMTP_PORT || 465);
    const secure = port === 465;
    const from = process.env.EMAIL_FROM?.trim() || `NusaBahasa <${smtpUser}>`;

    const transporter = nodemailer.createTransport({
      host,
      port,
      secure,
      auth: {
        user: smtpUser,
        pass: smtpPass,
      },
    });

    await transporter.sendMail({
      from,
      to: params.to,
      subject,
      text,
      html,
    });

    return { delivered: true, provider: 'smtp' };
  }

  // 2. Resend HTTP API (fallback bila sudah punya domain terverifikasi)
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (apiKey) {
    const from = process.env.EMAIL_FROM?.trim() || 'NusaBahasa <onboarding@resend.dev>';
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [params.to],
        subject,
        html,
        text,
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      console.error('[Resend error]', res.status, errText.slice(0, 300));
      throw new Error('Gagal mengirim email verifikasi. Pastikan alamat email valid.');
    }
    return { delivered: true, provider: 'resend' };
  }

  // 3. Mode development lokal tanpa provider email
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'Konfigurasi email belum lengkap. Isi SMTP_USER & SMTP_PASS (Gmail App Password) atau RESEND_API_KEY.'
    );
  }
  console.log(
    `\n[DEV EMAIL VERIFICATION] To: ${params.to} | Name: ${params.name} | OTP: ${params.code} (berlaku ${params.expiresMinutes} menit)\n`
  );
  return { delivered: false, provider: 'dev-log' };
}
