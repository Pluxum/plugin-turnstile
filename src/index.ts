import { definePlugin, type AuthGuardContext, type AuthGuardRejection } from '@pluxum/sdk'
import type {} from '@pluxum/sdk/forum'
import { Result } from 'better-result'
import { z } from 'zod'

import { TurnstilePublicConfig } from './contract.ts'
import { EXT_ID, SITEVERIFY_URL } from './shared.ts'

const SITEVERIFY_TIMEOUT_MS = 5_000

export const TurnstileConfig = z.object({
	siteKey: z
		.string()
		.trim()
		.max(256)
		.default('')
		.meta({
			title: 'Site Key',
			description: 'Cloudflare Turnstile 公开站点密钥（留空时不启用验证）',
			'x-i18n': {
				en: {
					title: 'Site Key',
					description: 'Public Cloudflare Turnstile site key (leave blank to disable checks).',
				},
				'pt-PT': {
					title: 'Site Key',
					description:
						'Chave pública do Cloudflare Turnstile (deixe em branco para desativar verificações).',
				},
			},
		}),
	secretKey: z
		.string()
		.optional()
		.meta({
			title: 'Secret Key',
			description: 'Cloudflare Turnstile 服务端密钥（使用 X25519 加密存储）',
			'x-ui': { widget: 'password' },
			'x-i18n': {
				en: {
					title: 'Secret Key',
					description: 'Cloudflare Turnstile server secret key (stored encrypted with X25519).',
				},
				'pt-PT': {
					title: 'Secret Key',
					description: 'Chave secreta do Cloudflare Turnstile (guardada cifrada com X25519).',
				},
			},
		}),
	protectRegister: z
		.boolean()
		.default(true)
		.meta({
			title: '保护注册表单',
			description: '新用户通过邮箱密码注册时要求完成人机验证',
			'x-ui': { widget: 'switch' },
			'x-i18n': {
				en: {
					title: 'Protect registration',
					description: 'Require Turnstile verification when creating a new email/password account.',
				},
				'pt-PT': {
					title: 'Proteger registo',
					description: 'Exigir verificação Turnstile ao criar uma nova conta por e-mail e palavra-passe.',
				},
			},
		}),
	protectLogin: z
		.boolean()
		.default(false)
		.meta({
			title: '保护登录表单',
			description: '邮箱密码登录时也要求完成人机验证',
			'x-ui': { widget: 'switch' },
			'x-i18n': {
				en: {
					title: 'Protect sign-in',
					description: 'Also require Turnstile verification on email/password sign-in.',
				},
				'pt-PT': {
					title: 'Proteger início de sessão',
					description: 'Exigir também verificação Turnstile ao iniciar sessão com e-mail e palavra-passe.',
				},
			},
		}),
	failOpen: z
		.boolean()
		.default(false)
		.meta({
			title: '验证服务异常时放行',
			description: '关闭（推荐）会在 Cloudflare 不可达时拒绝提交；开启则降级放行',
			'x-ui': { widget: 'switch' },
			'x-i18n': {
				en: {
					title: 'Fail open on network error',
					description:
						'When off (recommended), submissions are rejected if Cloudflare is unreachable.',
				},
				'pt-PT': {
					title: 'Permitir em caso de erro de rede',
					description:
						'Desativado (recomendado) recusa submissões se a Cloudflare estiver inacessível.',
				},
			},
		}),
})

export type TurnstileConfig = z.infer<typeof TurnstileConfig>

interface SiteVerifyResponse {
	readonly success?: boolean
	readonly 'error-codes'?: readonly string[]
}

export default class TurnstilePlugin extends definePlugin({
	id: 'turnstile',
	inject: ['forum', 'api'],
	config: TurnstileConfig,
	sudo: { config: true, enable: true, disable: true },
}) {
	override setup(): void {
		this.forum.registerUiSlots({ id: EXT_ID, slots: ['auth.register', 'auth.login'] })
		this.forum.registerAuthGuard({
			id: EXT_ID,
			check: (context) => this.verify(context),
		})
		this.api.registerExtAction({
			extId: EXT_ID,
			action: 'config',
			method: 'GET',
			login: false,
			input: z.object({}),
			output: TurnstilePublicConfig,
			handle: async () => Result.ok(await this.publicConfig()),
		})
	}

	private async publicConfig(): Promise<TurnstilePublicConfig> {
		const siteKey = this.ctx.config.siteKey.trim()
		const secret = (await this.ctx.secrets.get('secretKey'))?.trim() ?? ''
		const configured = siteKey !== '' && secret !== ''
		return {
			configured,
			siteKey: configured ? siteKey : '',
			protectRegister: this.ctx.config.protectRegister,
			protectLogin: this.ctx.config.protectLogin,
		}
	}

	private async verify(context: AuthGuardContext): Promise<AuthGuardRejection | undefined> {
		if (context.action === 'register' && !this.ctx.config.protectRegister) return undefined
		if (context.action === 'login' && !this.ctx.config.protectLogin) return undefined

		const siteKey = this.ctx.config.siteKey.trim()
		const secret = (await this.ctx.secrets.get('secretKey'))?.trim() ?? ''
		if (siteKey === '' || secret === '') return undefined

		const token = context.fields.token?.trim() ?? ''
		if (token === '') {
			return {
				code: 'invalid',
				message: '请先完成人机验证 / Please complete the human verification challenge.',
			}
		}

		const body = new URLSearchParams({ secret, response: token })
		if (context.clientAddress) body.set('remoteip', context.clientAddress)

		try {
			const response = await this.sendSiteVerify(body.toString())
			if (!response.ok) {
				this.ctx.log.warn('turnstile siteverify returned non-OK status', {
					status: response.status,
				})
				if (this.ctx.config.failOpen) return undefined
				return {
					code: 'unavailable',
					message: '人机验证服务暂时不可用，请稍后重试 / Verification service unavailable; try again.',
				}
			}
			const parsed = (await response.json()) as SiteVerifyResponse
			if (parsed.success === true) return undefined
			this.ctx.log.info('turnstile verification rejected', {
				action: context.action,
				errors: parsed['error-codes'] ?? [],
			})
			return {
				code: 'invalid',
				message: '人机验证未通过，请刷新重试 / Human verification failed; please try again.',
			}
		} catch (error) {
			this.ctx.log.warn('turnstile siteverify request failed', { error })
			if (this.ctx.config.failOpen) return undefined
			return {
				code: 'unavailable',
				message: '人机验证服务暂时不可用，请稍后重试 / Verification service unavailable; try again.',
			}
		}
	}

	/** Outbound verification call, overridable in unit tests without live network calls. */
	protected sendSiteVerify(encodedBody: string): Promise<Response> {
		return this.ctx.http.fetch(SITEVERIFY_URL, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: encodedBody,
			timeoutMs: SITEVERIFY_TIMEOUT_MS,
		})
	}
}
