# Sign-in

People can always use an email address and a password. Everything below is optional, and only the owner can change it, in **Settings → Sign-in**.

Before you start, check the address in **Settings → Wiki**, or start Wikeep with `--url https://wiki.example.com`. Providers send people back to that address.

## Single sign-on

| Provider | What to make there | Provider address |
| --- | --- | --- |
| Google | An OAuth client of type "Web application" | `https://accounts.google.com` |
| Microsoft Entra | An app registration | `https://login.microsoftonline.com/<tenant id>/v2.0` |
| GitHub | An OAuth app | Not needed |
| Okta, Keycloak, Authentik, Auth0, GitLab, Zitadel | A web app that uses OpenID Connect | Its issuer address |

1. Add the provider in Wikeep with its client ID and secret.
2. Open it again and copy the return address. It looks like `https://wiki.example.com/api/sso/abc123/back`.
3. Give that address to the provider as the redirect or callback address.

**New people can join by themselves** decides whether someone without an account gets one. Combine it with **Only these email domains** so that only your company can join.

**Our company controls every address at this provider** lets someone who already has a password account sign in with the provider straight away, matched by email address. Turn it on only for a provider where nobody outside can pick their own address. Without it, people sign in with their password once and connect the provider in **Settings → You**.

**Turn off passwords** makes everyone except the owner use single sign-on.

**Copy groups from this claim** keeps groups up to date. Tell your provider to add a list of group names to the ID token, often in a claim called `groups`, and write its name here. People join and leave those groups each time they sign in. A group you made in Wikeep by hand is never touched, even if it has the same name.

SAML is not supported. Most providers that offer it also offer OpenID Connect.

## Company directory

Works with LDAP and Active Directory. Wikeep looks the person up with the account you give it, then checks their password by signing in to the directory as them. It never stores that password.

Use `ldaps://`, or switch on StartTLS, so passwords are not sent in the clear. For Active Directory set the work name field to `sAMAccountName`.

To copy groups, fill in the field that lists them. In Active Directory that is `memberOf`.

## Automatic accounts

Without this, someone who leaves your company cannot sign in with single sign-on any more, but still has an account here until an admin removes it. With SCIM 2.0, your company's system adds people and groups by itself, and removes them the moment they leave.

1. Open **Settings → Sign-in → Automatic accounts** and switch it on. Copy the address and the key.
2. Paste both into your company's system:

| | Address goes in | Key goes in | Also set |
| --- | --- | --- | --- |
| Okta, in your app's **Provisioning** tab | SCIM connector base URL | Authorization | Unique identifier field `userName`, authentication mode **HTTP Header** |
| Microsoft Entra, in your enterprise application's **Provisioning** page | Tenant URL | Secret Token | |

3. Try it with one person before you add everyone.

Good to know:

- Someone who already has an account under the same address is not added twice. Your system finds them and looks after them from then on.
- Removing someone signs them out everywhere at once. What they wrote stays.
- The owner cannot be removed or moved to another address this way.
- New people are members. Only a person can make someone an admin.
- The key can add and remove people, so keep it like a password. Making a new one stops the old one.

It was tested with the requests that the standard, Okta and Entra describe, but not yet with a live Okta or Entra account.

## Rules for everyone

The owner sets these in **Settings → Sign-in**:

| Rule | What it does |
| --- | --- |
| Everyone needs two-step sign-in | People who sign in with a password, here or from a company directory, can do nothing else until they have set it up |
| Pages can be shared with a public link | Switch it off, and every public link stops working |
| Signed out after | How long someone can stay away before they have to sign in again |
| Who can create spaces | Everyone except guests, or admins only |
| Who can export a space | Everyone who can read it, or only people who manage it |

## Two-step sign-in

Anyone with a password can turn it on in **Settings → You**. They get eight recovery codes. If someone loses both phone and codes, run this on the server. It sets a new password and turns two-step sign-in off:

```
wikeep password sam@example.com
```

## Devices

**Settings → You** lists where you are signed in. Lost a phone? Sign it out there. An admin can sign someone out everywhere in **Settings → People**.

## When someone leaves

- **Remove** signs them out, stops their access keys and keeps what they wrote. You can let them back in.
- **Forget this person**, for someone who was removed, also deletes their name, address, sign-ins, reactions and activity. Their pages and comments stay, by "Former member". It cannot be undone, and older copies in your backups still have their name until those are gone.
- Private spaces are closed to admins and the owner. When everyone who managed one has left, the owner can take it over in **Settings → People**. That is written in the activity list.
- The owner can hand over the wiki in **Settings → People**. If the owner is already gone, run `wikeep owner sam@example.com` on the server.

Everyone can download what the wiki knows about them in **Settings → You**.
