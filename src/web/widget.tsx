import { useLingui } from '@lingui/react'
import type { AuthSlotProps } from '@pluxum/sdk/web'
import { getForumJson } from '@pluxum/ui'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

import type { TurnstilePublicConfig } from '../contract.ts'
import { EXT_ID } from '../shared.ts'

const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

interface TurnstileApi {
	render(
		container: HTMLElement,
		options: {
			sitekey: string
			theme?: 'light' | 'dark' | 'auto'
			callback?: (token: string) => void
			'expired-callback'?: () => void
			'error-callback'?: () => void
		},
	): string
	reset(widgetId: string): void
	remove(widgetId: string): void
}

declare global {
	interface Window {
		turnstile?: TurnstileApi
		__pluxumTurnstileLoad?: Promise<TurnstileApi>
	}
}

function loadTurnstileScript(): Promise<TurnstileApi> {
	if (typeof window === 'undefined') {
		return Promise.reject(new Error('Turnstile is browser-only'))
	}
	if (window.turnstile) return Promise.resolve(window.turnstile)
	if (window.__pluxumTurnstileLoad) return window.__pluxumTurnstileLoad
	window.__pluxumTurnstileLoad = new Promise<TurnstileApi>((resolve, reject) => {
		const existing = document.querySelector<HTMLScriptElement>(`script[src="${SCRIPT_SRC}"]`)
		const onReady = () => {
			if (window.turnstile) resolve(window.turnstile)
			else reject(new Error('Turnstile script loaded without global API'))
		}
		if (existing) {
			existing.addEventListener('load', onReady, { once: true })
			existing.addEventListener('error', () => reject(new Error('Failed to load Turnstile')), {
				once: true,
			})
			return
		}
		const script = document.createElement('script')
		script.src = SCRIPT_SRC
		script.async = true
		script.defer = true
		script.addEventListener('load', onReady, { once: true })
		script.addEventListener('error', () => reject(new Error('Failed to load Turnstile')), {
			once: true,
		})
		document.head.appendChild(script)
	})
	return window.__pluxumTurnstileLoad
}

export function TurnstileAuthSlot({ mode, error }: AuthSlotProps) {
	const { _ } = useLingui()
	const [mounted, setMounted] = useState(false)
	const [token, setToken] = useState('')
	const [loadFailed, setLoadFailed] = useState(false)
	const containerRef = useRef<HTMLDivElement | null>(null)
	const widgetIdRef = useRef<string | null>(null)

	useEffect(() => {
		setMounted(true)
	}, [])

	const configQuery = useQuery({
		queryKey: [EXT_ID, 'config'],
		queryFn: ({ signal }) => getForumJson<TurnstilePublicConfig>(`/ext/${EXT_ID}/config`, signal),
		staleTime: 60_000,
	})

	const cfg = configQuery.data
	const active =
		cfg?.configured === true &&
		cfg.siteKey !== '' &&
		(mode === 'register' ? cfg.protectRegister : cfg.protectLogin)

	useEffect(() => {
		if (!mounted || !active || !cfg?.siteKey || !containerRef.current) return
		let cancelled = false
		setLoadFailed(false)
		loadTurnstileScript()
			.then((api) => {
				if (cancelled || !containerRef.current) return
				widgetIdRef.current = api.render(containerRef.current, {
					sitekey: cfg.siteKey,
					theme: 'auto',
					callback: (nextToken) => setToken(nextToken),
					'expired-callback': () => setToken(''),
					'error-callback': () => setToken(''),
				})
			})
			.catch(() => {
				if (!cancelled) setLoadFailed(true)
			})
		return () => {
			cancelled = true
			const id = widgetIdRef.current
			widgetIdRef.current = null
			if (id !== null) {
				try {
					window.turnstile?.remove(id)
				} catch {
					// Ignore cleanup errors if the widget was already detached.
				}
			}
		}
	}, [mounted, active, cfg?.siteKey])

	// Turnstile tokens are single-use: reset the widget whenever the form returns an error.
	useEffect(() => {
		if (!error || widgetIdRef.current === null) return
		setToken('')
		try {
			window.turnstile?.reset(widgetIdRef.current)
		} catch {
			// Ignore reset errors if widget is mid-mount.
		}
	}, [error])

	if (!active) return null

	return (
		<div className="turnstile-slot">
			<input type="hidden" name={`ext.${EXT_ID}.token`} value={token} />
			<div ref={containerRef} className="turnstile-widget" />
			{loadFailed && <p className="turnstile-error">{_('turnstile.load_failed')}</p>}
		</div>
	)
}
