# Sign-in

People can always use an email address and a password. Everything below is optional, and only the owner can change it, in **Settings → Sign-in**.

Before you start, check the address in **Settings → Wiki**, or start Quillhouse with `--url https://wiki.example.com`. Providers send people back to that address.

## Single sign-on

| Provider | What to make there | Provider address |
| --- | --- | --- |
| Google | An OAuth client of type "Web application" | `https://accounts.google.com` |
| Microsoft Entra | An app registration | `https://login.microsoftonline.com/<tenant id>/v2.0` |
| GitHub | An OAuth app | Not needed |
| Okta, Keycloak, Authentik, Auth0, GitLab, Zitadel | A web app that uses OpenID Connect | Its issuer address |

1. Add the provider in Quillhouse with its client ID and secret.
2. Open it again and copy the return address. It looks like `https://wiki.example.com/api/sso/abc123/back`.
3. Give that address to the provider as the redirect or callback address.

**New people can join by themselves** decides whether someone without an account gets one. Combine it with **Only these email domains** so that only your company can join.

**Our company controls every address at this provider** lets someone who already has a password account sign in with the provider straight away, matched by email address. Turn it on only for a provider where nobody outside can pick their own address. Without it, people sign in with their password once and connect the provider in **Settings → You**.

**Turn off passwords** makes everyone except the owner use single sign-on.

## Company directory

Works with LDAP and Active Directory. Quillhouse looks the person up with the account you give it, then checks their password by signing in to the directory as them. It never stores that password.

Use `ldaps://`, or switch on StartTLS, so passwords are not sent in the clear. For Active Directory set the work name field to `sAMAccountName`.

## Two-step sign-in

Anyone with a password can turn it on in **Settings → You**. They get eight recovery codes. If someone loses both phone and codes, run this on the server. It sets a new password and turns two-step sign-in off:

```
quillhouse password sam@example.com
```
