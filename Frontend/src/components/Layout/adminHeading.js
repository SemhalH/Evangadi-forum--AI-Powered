// The top-bar title and subtitle of the /admin page, by role. Moderators use
// the same page as administrators but cannot manage accounts, so their heading
// must not promise it (the sidebar and the page itself already say "Moderation").

const ADMIN_HEADING = {
  title: 'Administration',
  subtitle: 'Platform metrics, account management, content moderation, and audit activity.',
};

const MODERATOR_HEADING = {
  title: 'Moderation',
  subtitle: 'Review reported content, moderate questions and answers, and view audit activity.',
};

export function adminHeading(role) {
  return role === 'moderator' ? MODERATOR_HEADING : ADMIN_HEADING;
}
