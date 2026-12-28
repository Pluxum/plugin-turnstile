# Cloudflare Turnstile for Pluxum

Official [Pluxum](https://github.com/Pluxum/pluxum) module (`@pluxum/plugin-turnstile`) that protects email/password registration and (optionally) sign-in forms with [Cloudflare Turnstile](https://www.cloudflare.com/products/turnstile/).

## Features

- Renders the Turnstile widget inside `/login` (`auth.register` and `auth.login` slots) and automatically resets single-use tokens on failed submits.
- Stores the Cloudflare Turnstile Secret Key encrypted via Pluxum's X25519 keyring (`this.ctx.secrets`).
- Verifies tokens server-side against `https://challenges.cloudflare.com/turnstile/v0/siteverify` via `this.ctx.http.fetch` before account creation or credential checks.
- Passes through safely until both Site Key and Secret Key are configured in **Admin → Modules → Cloudflare Turnstile**.
- Configurable `protectRegister`, `protectLogin`, and `failOpen` policies.

## Install

In Pluxum (Plugin API `^1.5.0`), open **Admin → Modules → Add module** and install `@pluxum/plugin-turnstile`.

## Develop

```sh
pnpm install
pnpm typecheck
pnpm test
pnpm build
```

## License

AGPL-3.0-only
