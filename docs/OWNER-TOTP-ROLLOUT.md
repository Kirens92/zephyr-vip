# Owner TOTP enforcement rollout

## Purpose

Require authenticator-based two-factor authentication for interactive owner accounts before they can use privileged admin APIs.

## Enable

Set this Coolify environment variable:

```env
OWNER_TOTP_REQUIRED=1
```

Redeploy the application after saving the environment variable.

## Owner enrollment

1. Sign in at `/admin` using the owner's username and password.
2. An owner account without 2FA is directed to the Team / Security area.
3. Select **Set up 2FA**.
4. Add the displayed setup key to an authenticator app.
5. Enter the current six-digit code to confirm enrollment.
6. After confirmation, the rest of the owner panel becomes available.

Existing owner sessions without TOTP are restricted as soon as the flag is enabled. They are not deleted; they can be used to complete enrollment.

## Emergency access

The `ADMIN_TOKEN` path remains a break-glass owner path and bypasses the interactive TOTP enrollment gate. Keep it long, random, stored only as a secret in Coolify, and do not use it for routine administration. This preserves emergency recovery if the authenticator device is unavailable.

## Scope

- Applies only to owner accounts authenticated with an admin session.
- Moderator accounts are unchanged.
- The owner can still open the account page, set up TOTP, confirm enrollment, and change their password while enrollment is pending.
- Disabling 2FA is blocked for an owner session while the policy is enabled.
- The policy does not alter giveaway drawing, seed generation, hashes, or Provably Fair verification.

## Rollback

If enrollment cannot be completed, set `OWNER_TOTP_REQUIRED=0` (or remove the variable) and redeploy. Investigate the account's encrypted TOTP state before attempting any database edits.

## Validation status

This branch has been reviewed statically. Runtime tests, browser tests, Coolify deployment, and production login/enrollment have not been performed.
