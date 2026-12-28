import { z } from 'zod'

export const TurnstilePublicConfig = z.object({
	configured: z.boolean(),
	siteKey: z.string(),
	protectRegister: z.boolean(),
	protectLogin: z.boolean(),
})

export type TurnstilePublicConfig = z.infer<typeof TurnstilePublicConfig>
