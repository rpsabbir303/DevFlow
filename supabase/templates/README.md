# DevFlow Auth email templates

Supabase Auth sends these emails. The application SMTP mailer sends task assignment notifications only.

| Supabase Auth template | Local file | Subject |
| --- | --- | --- |
| Invite user | `invite.html` | `Activate your DevFlow account` |
| Reset password | `recovery.html` | `{{ if .Data.activation_email }}Activate your DevFlow account{{ else }}Reset your DevFlow password{{ end }}` |

`supabase/config.toml` loads these files for the local Supabase stack. Restart the local stack after edits.

For a hosted Supabase project, copy each file into **Authentication → Email Templates** in the Supabase dashboard and set the corresponding subject there. The repository config does not update hosted templates. Keep `{{ .ConfirmationURL }}` in each CTA and fallback link; Supabase generates and verifies that one-time link. The recovery template's `activation_email` branch covers resending invitations to an existing unactivated Auth user. Do not replace it with a separate SMTP send.

The template deliberately says links expire without naming a fixed duration. Supabase Auth's token lifetime and DevFlow's invitation lifetime can be configured independently; a fixed duration in the copy could be wrong. The activation page and reset page handle expired links.
