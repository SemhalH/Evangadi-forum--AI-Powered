/**
 * The two emails sent by the auth flows. Each returns `{ subject, html, text }`;
 * the plain-text part is sent too, for clients that do not show HTML.
 *
 * Every value that came from a user (their name) is HTML-escaped, and the
 * link is escaped for use inside an attribute.
 */

const APP_NAME = "Evangadi Forum";

const escapeHtml = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

/** 1440 -> "24 hours", 30 -> "30 minutes", 1 -> "1 minute". */
export const describeDuration = (minutes) => {
  if (minutes >= 60 && minutes % 60 === 0) {
    const hours = minutes / 60;
    return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  }
  return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
};

const greeting = (firstName) =>
  typeof firstName === "string" && firstName.trim()
    ? `Hi ${firstName.trim()},`
    : "Hello,";

const layout = ({ preheader, heading, paragraphs, buttonLabel, link, notes }) => `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(heading)}</title>
  </head>
  <body style="margin:0;padding:0;background:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1f2933;">
    <span style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheader)}</span>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f7;padding:24px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:8px;padding:32px;">
            <tr>
              <td>
                <p style="margin:0 0 24px;font-size:14px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;color:#52606d;">${APP_NAME}</p>
                <h1 style="margin:0 0 16px;font-size:22px;line-height:1.3;color:#102a43;">${escapeHtml(heading)}</h1>
                ${paragraphs.map((p) => `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;">${escapeHtml(p)}</p>`).join("\n                ")}
                <p style="margin:24px 0;">
                  <a href="${escapeHtml(link)}" style="display:inline-block;background:#1d4ed8;color:#ffffff;text-decoration:none;font-size:15px;font-weight:600;padding:12px 24px;border-radius:6px;">${escapeHtml(buttonLabel)}</a>
                </p>
                <p style="margin:0 0 16px;font-size:13px;line-height:1.6;color:#52606d;">If the button does not work, copy this link into your browser:<br /><a href="${escapeHtml(link)}" style="color:#1d4ed8;word-break:break-all;">${escapeHtml(link)}</a></p>
                ${notes.map((n) => `<p style="margin:0 0 8px;font-size:13px;line-height:1.6;color:#52606d;">${escapeHtml(n)}</p>`).join("\n                ")}
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

const plain = ({ firstName, paragraphs, link, notes }) =>
  [
    greeting(firstName),
    "",
    ...paragraphs.flatMap((p) => [p, ""]),
    link,
    "",
    ...notes,
    "",
    `— The ${APP_NAME} team`,
  ].join("\n");

/**
 * @param {{ firstName?: string, link: string, expiresInMinutes: number }} data
 */
export const renderVerificationEmail = ({ firstName, link, expiresInMinutes }) => {
  const paragraphs = [
    `Welcome to ${APP_NAME}! Please confirm that this is your email address so you can start asking and answering questions.`,
  ];
  const notes = [
    `This link can be used once and expires in ${describeDuration(expiresInMinutes)}. You can ask for a new one from the sign-in page.`,
    `If you did not create an ${APP_NAME} account, you can safely ignore this email.`,
  ];
  return {
    subject: `Verify your email address for ${APP_NAME}`,
    html: layout({
      preheader: "Confirm your email address to finish setting up your account.",
      heading: "Verify your email address",
      paragraphs: [greeting(firstName), ...paragraphs],
      buttonLabel: "Verify email address",
      link,
      notes,
    }),
    text: plain({ firstName, paragraphs, link, notes }),
  };
};

/**
 * @param {{ firstName?: string, link: string, expiresInMinutes: number }} data
 */
export const renderPasswordResetEmail = ({ firstName, link, expiresInMinutes }) => {
  const paragraphs = [
    `We received a request to reset the password for your ${APP_NAME} account. Use the link below to choose a new one.`,
  ];
  const notes = [
    `This link can be used once and expires in ${describeDuration(expiresInMinutes)}.`,
    "If you did not ask for this, you can safely ignore this email: your password will not change.",
  ];
  return {
    subject: `Reset your ${APP_NAME} password`,
    html: layout({
      preheader: "Use this link to choose a new password.",
      heading: "Reset your password",
      paragraphs: [greeting(firstName), ...paragraphs],
      buttonLabel: "Choose a new password",
      link,
      notes,
    }),
    text: plain({ firstName, paragraphs, link, notes }),
  };
};
