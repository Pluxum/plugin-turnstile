import type { Principal } from '@pluxum/domain'
import { createTestRuntime, type TestRuntimeHarness } from '@pluxum/runtime/testing'
import { definePlugin, type AuthGuardContribution } from '@pluxum/sdk'
import type { ApiService, ForumService } from '@pluxum/sdk/forum'
import { afterEach, expect, test } from 'vitest'

import type { TurnstilePublicConfig } from '../src/contract.ts'
import TurnstilePlugin from '../src/index.ts'

const guest: Principal = { userId: null, roles: ['guest'] }

type Action = Parameters<ApiService['registerExtAction']>[0]
let actions: Map<string, Action>
let authGuard: AuthGuardContribution | undefined
let harness: TestRuntimeHarness | undefined
let responder: (body: URLSearchParams) => Promise<Response>

class TestableTurnstilePlugin extends TurnstilePlugin {
	protected override sendSiteVerify(encodedBody: string): Promise<Response> {
		return responder(new URLSearchParams(encodedBody))
	}
}

class FakeForum extends definePlugin({ id: 'fake-forum', provides: 'forum' }) {
	override setup(): ForumService {
		const used: Partial<ForumService> = {
			registerUiSlots: () => () => {},
			registerAuthGuard: (guard) => {
				authGuard = guard
				return () => {
					authGuard = undefined
				}
			},
		}
		return used as ForumService
	}
}

class FakeApi extends definePlugin({ id: 'fake-api', provides: 'api' }) {
	override setup(): ApiService {
		const used: Partial<ApiService> = {
			registerExtAction: (action) => {
				actions.set(action.action, action as unknown as Action)
				return () => {}
			},
		}
		return used as ApiService
	}
}

async function boot(
	config: Record<string, unknown> = {},
	secretKey?: string,
) {
	actions = new Map()
	authGuard = undefined
	responder = async () => Response.json({ success: true })
	harness = await createTestRuntime()
	harness.register(FakeForum)
	harness.register(FakeApi)
	harness.register(TestableTurnstilePlugin, { config })
	await harness.runtime.startAll()
	if (secretKey !== undefined) {
		await harness.runtime.setSecret('turnstile', 'secretKey', secretKey)
	}
}

async function getConfig(): Promise<TurnstilePublicConfig> {
	const action = actions.get('config')!
	const res = await action.handle({
		principal: guest,
		input: {},
		signal: new AbortController().signal,
	})
	return res.unwrap() as TurnstilePublicConfig
}

afterEach(async () => {
	if (harness) {
		await harness.close()
		harness = undefined
	}
})

test('passes through when siteKey or secretKey is not yet configured', async () => {
	await boot({ siteKey: 'site-123' })
	expect(await getConfig()).toMatchObject({ configured: false, siteKey: '' })
	const verdict = await authGuard?.check?.({
		action: 'register',
		email: 'a@example.com',
		clientAddress: '1.2.3.4',
		fields: {},
	})
	expect(verdict).toBeUndefined()
})

test('verifies registration tokens against Cloudflare siteverify and honors protectLogin', async () => {
	await boot({ siteKey: 'site-123', protectRegister: true, protectLogin: false }, 'secret-xyz')
	expect(await getConfig()).toEqual({
		configured: true,
		siteKey: 'site-123',
		protectRegister: true,
		protectLogin: false,
	})

	// Missing token on register is refused
	const missing = await authGuard?.check?.({
		action: 'register',
		email: 'a@example.com',
		clientAddress: '203.0.113.5',
		fields: {},
	})
	expect(missing?.code).toBe('invalid')

	// Login is not protected when protectLogin is false
	const loginAllowed = await authGuard?.check?.({
		action: 'login',
		email: 'a@example.com',
		clientAddress: '203.0.113.5',
		fields: {},
	})
	expect(loginAllowed).toBeUndefined()

	// Valid token passes and sends secret + remoteip
	let seen: URLSearchParams | undefined
	responder = async (params) => {
		seen = params
		return Response.json({ success: params.get('response') === 'valid-tok' })
	}

	const ok = await authGuard?.check?.({
		action: 'register',
		email: 'a@example.com',
		clientAddress: '203.0.113.5',
		fields: { token: 'valid-tok' },
	})
	expect(ok).toBeUndefined()
	expect(seen?.get('secret')).toBe('secret-xyz')
	expect(seen?.get('remoteip')).toBe('203.0.113.5')

	// Rejected token fails
	const bad = await authGuard?.check?.({
		action: 'register',
		email: 'a@example.com',
		clientAddress: '203.0.113.5',
		fields: { token: 'expired-tok' },
	})
	expect(bad?.code).toBe('invalid')
})

test('handles Cloudflare network errors according to failOpen', async () => {
	await boot({ siteKey: 'site-123', failOpen: false }, 'secret-xyz')
	responder = async () => {
		throw new Error('network timeout')
	}
	const closed = await authGuard?.check?.({
		action: 'register',
		email: 'a@example.com',
		clientAddress: null,
		fields: { token: 'tok' },
	})
	expect(closed?.code).toBe('unavailable')

	await harness!.runtime.updateConfig('turnstile', { siteKey: 'site-123', failOpen: true })
	const open = await authGuard?.check?.({
		action: 'register',
		email: 'a@example.com',
		clientAddress: null,
		fields: { token: 'tok' },
	})
	expect(open).toBeUndefined()
})
