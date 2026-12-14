# MR Vision Oilfield Services — website rebuild

A static rebuild of www.mrvpl.com. Every page is generated ahead of time as plain HTML, so the
live server runs no CMS or database.

## Run it

```bash
npm install
```

```bash
npm run dev
```

```bash
npm run build
```

`npm run build` writes the finished site to `dist/`. Upload the contents of `dist/` to the web
root of any static host. `public/.htaccess` holds the redirects and caching rules for
Apache/LiteSpeed hosting (for example Hostinger).

## Where things are

| Path | What it holds |
|---|---|
| `src/data/site.json` | Navigation, home page copy, offices, phones, emails, social links, form endpoints, spelling corrections |
| `src/data/services.json` | The 12 services |
| `src/data/projects.json` | The 95 projects (`facts` = Activity/Client/Place/Period, `body` = description, `bodyRaw` = text as exported) |
| `src/data/clients.json` | Clients and logos |
| `src/data/team.json` | Top management profiles |
| `src/data/pages.json` | About page and the three "Why choose us" pages |
| `src/assets/site/` | Images exported from the current site; optimised automatically at build time |
| `src/pages/` | One file per page type |
| `src/styles/global.css` | All styling, with colours and fonts as variables at the top |

## Content source

All text and images were exported read-only from the public pages of www.mrvpl.com on
14 December 2026. Nothing was changed on the live site. Web addresses are the same as on the
current site, with a trailing slash; addresses that no longer exist are redirected in
`public/.htaccess`.

## Open items before launch

1. **Forms.** `forms.contactEndpoint` and `forms.careerEndpoint` in `site.json` are empty. Until
   they are set, both forms open the visitor's email app with the fields filled in. Set them to a
   form handler URL to send in the background and to enable CV upload (PDF/Word only).
2. **Phone number.** "Give us a call" dials +971 2 63 33045 (first number on the Contact page).
   The current site dials 09388129080. Confirm which is right.
3. **Spelling corrections.** Listed under `corrections` in `site.json`; remove any that are wrong.
4. **Logo.** The only logo available is a 659×197 PNG on a white background. A vector original
   would look sharper and could sit directly on the hero photo.
5. **Hero photo.** The source is 1280×720. A larger original would look sharper on big screens.
6. **Careers email.** Applications go to info@mrvpl.com (`careersEmail`); change if needed.
7. **`.htaccess`.** Written for Apache/LiteSpeed but not yet tested on the real host.
8. **Editing screen and analytics.** Not included yet.
