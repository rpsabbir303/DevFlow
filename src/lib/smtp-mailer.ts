import nodemailer from 'nodemailer'

export async function sendSmtpMail(message: { to: string; subject: string; html: string; text: string }) {
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_FROM_EMAIL, SMTP_FROM_NAME } = process.env
  if (![SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_FROM_EMAIL, SMTP_FROM_NAME].every(Boolean)) {
    throw new Error('SMTP configuration is incomplete')
  }
  const port = Number(SMTP_PORT)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('SMTP_PORT is invalid')
  const transport = nodemailer.createTransport({
    host: SMTP_HOST,
    port,
    secure: port === 465,
    requireTLS: port !== 465,
    auth: { user: SMTP_USER, pass: SMTP_PASSWORD },
  })
  await transport.sendMail({
    from: { name: SMTP_FROM_NAME!, address: SMTP_FROM_EMAIL! },
    to: message.to,
    subject: message.subject,
    html: message.html,
    text: message.text,
  })
}
