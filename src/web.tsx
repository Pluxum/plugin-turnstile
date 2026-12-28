import { defineWebPlugins } from '@pluxum/sdk/web'

import { EXT_ID } from './shared.ts'
import { TurnstileAuthSlot } from './web/widget.tsx'

export const webPlugins = defineWebPlugins({
	[EXT_ID]: {
		slots: {
			'auth.register': TurnstileAuthSlot,
			'auth.login': TurnstileAuthSlot,
		},
	},
})
