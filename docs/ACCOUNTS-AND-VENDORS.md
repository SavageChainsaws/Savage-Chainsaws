# Savage Chainsaws: Who Provides What

*Started 2026-11-22. A lookup table for "which company do I pay for this?" Update it whenever a service moves to a different provider.*

## Quick reference

| Service | Provider | Where to manage it |
|---|---|---|
| **Domain name** `savagechainsaws.com` | **Domain.com** (part of Network Solutions) | networksolutions.com → My Account → Renewal Center. Auto-renews. Expires 07/04/2027. |
| **Business email** `@savagechainsaws.com` (Google Workspace: Gmail, Drive, etc.) | **Wix** (Wix is the Google Workspace *reseller*) | manage.wix.com → the "Savage Chainsaws" site dashboard → the payment-method / billing banner, or Settings → Billing & Payments |
| **Wix website** | **Wix** | manage.wix.com → "Savage Chainsaws" site |
| **Shop app** `app.savagechainsaws.com` | **Vercel** (hosting) + **Supabase** (database) | See `docs/HANDOFF.md` |

**The domain and the email come from different companies.** Domain.com does **not** sell the email.

## Fix: "Your Google Workspace subscription has been suspended by your reseller"

**What it means:** Google is blocking the @savagechainsaws.com email because the **reseller (Wix)** did not get paid. Google cannot fix this. Domain.com cannot fix it either.

**First seen:** 2026-11-22. Wix showed: *"We couldn't process the renewal payment for your business email @savagechainsaws.com. Update your payment method."*

**Steps:**
1. Log in at **manage.wix.com** and open the **Savage Chainsaws** site.
2. Click **Update Payment Method** in the alert (bell icon, top right), or go to **Settings → Billing & Payments**.
3. Update the card, or replace it if it expired, and make sure the Google Workspace renewal goes through.
4. Wait up to a few hours, then try Gmail again. If it is still suspended, contact **Wix support** (not Google, not Domain.com). Ask them to "lift the Google Workspace reseller suspension for savagechainsaws.com."

**Act fast.** Google only keeps a suspended account's email and files for a limited time before deleting them.

**To prevent it:** keep the card on file at Wix current. When you get a new card, update it at **both** Wix (email) and Domain.com (domain).
