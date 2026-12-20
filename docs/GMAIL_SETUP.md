# Gmail setup (Google OAuth)

The app sends email through **your own Gmail account** using the official Gmail API.

- It asks for one Gmail permission: **send email** (`gmail.send`). It also asks for your email address (`openid email`) so it can show which account is connected.
- It cannot read your inbox.
- Your Google password is never seen or stored. The OAuth refresh token is encrypted with AES-256-GCM in the local SQLite database.

**Cost:** free. Creating a Google Cloud project and using the Gmail API doesn't require billing or a credit card. Gmail's normal sending limits still apply.

> Google renames console menus fairly often. If a label below doesn't match what you see, look for the closest equivalent (the console may call this area "Google Auth Platform" or "OAuth consent screen").

## 1. Create a project and enable the Gmail API
1. Go to https://console.cloud.google.com/ and create a new project, for example "Job Outreach Agent".
2. Open **APIs & Services → Library**, search for **Gmail API**, and click **Enable**.

## 2. Configure the consent screen
1. Open **Google Auth Platform** (or **APIs & Services → OAuth consent screen**).
2. Fill in **Branding**: app name, your email as the support email, and your email as the developer contact.
3. Under **Audience**, choose **External** and add your own Gmail address as a **test user**.
4. Under **Data Access** (or "Scopes"), add `.../auth/gmail.send`. The `openid` and `email` scopes are basic scopes and need no review.

### Testing vs. production (important)
- **Testing** publishing status: Google **expires refresh tokens after 7 days**. You'll have to click "Connect Gmail" again roughly weekly. This is the safest option.
- **In production** without verification: tokens no longer expire weekly, but Google shows an **"unverified app"** warning when you connect. Click *Advanced → Go to … (unsafe)*. This is acceptable for an app only you use. Verification is only needed if you distribute the app to other people.

## 3. Create OAuth credentials
1. Go to **Clients** (or **APIs & Services → Credentials**), then **Create client → OAuth client ID**.
2. Set **Application type** to **Web application**.
3. Under **Authorized redirect URIs**, add exactly:
   ```
   http://localhost:4000/api/gmail/oauth/callback
   ```
4. Copy the **Client ID** and **Client secret**.

## 4. Configure `.env`
```
GOOGLE_CLIENT_ID=xxxxxxxx.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=xxxxxxxx
GOOGLE_REDIRECT_URI=http://localhost:4000/api/gmail/oauth/callback
TOKEN_ENCRYPTION_KEY=<64 hex chars>
```
Generate the key with:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```
Keep this key safe. If you change it, you'll have to reconnect Gmail.

Restart `npm run dev`, then open **Settings → Gmail → Connect Gmail**. Make sure the "Send email on your behalf" box is ticked.

**Sending is off until you turn it on.** With `EMAIL_SENDING` unset (the default, in every environment) you can connect Gmail, generate, edit and approve drafts, but every send stops with "Email sending is turned off on this server" before Gmail is contacted. To send real email, add this to `.env` and restart:

```
EMAIL_SENDING=enabled
```

## How sending is protected
- An email can only be sent if **all** of these are true:
  - sending is turned on (`EMAIL_SENDING=enabled`)
  - the message is **approved**
  - it has no unresolved fact-check flags
  - the contact is **approved**
  - the contact's email is `verified_public` or `user_provided`
- You also confirm every send in a dialog.
- A **daily limit** applies (default 10; change it in Settings).
- Each message has a unique idempotency key, so the same email can't be sent twice.
- If the connection drops mid-send, the app can't know whether Gmail sent the email. It marks the email "outcome unknown" and **never retries automatically**. Check your Gmail **Sent** folder and click *It was sent* or *It was not sent*.

## Disconnecting
- Use **Settings → Gmail → Disconnect**. This revokes the token and deletes it from the database.
- You can also remove access at https://myaccount.google.com/permissions.
