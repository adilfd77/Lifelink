const nodemailer = require('nodemailer');
const { ApiError } = require('../errors');

/**
 * E-mail sender.
 *
 * On Render's FREE plan outbound SMTP (ports 25/465/587) is blocked, so Gmail
 * SMTP cannot work there. When BREVO_API_KEY is set we send over HTTPS
 * (port 443) with Brevo's API instead. Without it we fall back to SMTP, which
 * is fine on your own PC.
 */

let transport = null;

function getTransport() {
  if (transport) return transport;
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS) {
    throw new ApiError(503, 'The e-mail service is not configured on the server.', 'mail-not-configured');
  }
  transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT) || 587,
    secure: process.env.SMTP_SECURE === 'true',
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 20000,
  });
  return transport;
}

async function sendWithBrevo(to, subject, text) {
  const senderEmail = process.env.MAIL_FROM_EMAIL || process.env.SMTP_USER;
  if (!senderEmail) {
    throw new ApiError(503, 'The e-mail service is not configured on the server.', 'mail-not-configured');
  }
  let res;
  try {
    res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'api-key': process.env.BREVO_API_KEY,
      },
      body: JSON.stringify({
        sender: { name: process.env.MAIL_FROM_NAME || 'LifeLink', email: senderEmail },
        to: [{ email: to }],
        subject,
        textContent: text,
      }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    console.error(`Brevo: no answer (${e.name}: ${e.message})`);
    throw new ApiError(502, 'Could not send the e-mail right now. Try again.', 'mail-failed');
  }
  if (!res.ok) {
    console.error('Brevo error', res.status, (await res.text()).slice(0, 300));
    throw new ApiError(502, 'Could not send the e-mail right now. Try again.', 'mail-failed');
  }
}

async function sendMail(to, subject, text) {
  if (process.env.BREVO_API_KEY) return sendWithBrevo(to, subject, text);
  try {
    await getTransport().sendMail({
      from: process.env.MAIL_FROM || process.env.SMTP_USER,
      to, subject, text,
    });
  } catch (e) {
    if (e instanceof ApiError) throw e;
    console.error('SMTP error:', e.message);
    throw new ApiError(502, 'Could not send the e-mail right now. Try again.', 'mail-failed');
  }
}

module.exports = { sendMail };
