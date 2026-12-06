import {test, expect} from '../../support/fixtures'

test.describe('Profile menu', () => {
	test.use({hasTouch: true})

	test('closes when tapping Settings, including on the settings page', async ({authenticatedPage: page}) => {
		await page.setViewportSize({width: 375, height: 800})
		const header = page.locator('.navbar')
		const trigger = header.locator('.username-dropdown-trigger')
		const settings = header.getByRole('link', {name: 'Settings', exact: true})

		for (const path of ['/user/settings/general', '/']) {
			await page.goto(path)
			await trigger.tap()
			await settings.tap()
			await expect(trigger).toHaveAttribute('aria-expanded', 'false')
			await expect(settings).not.toBeVisible()
			await expect(page).toHaveURL(/\/user\/settings\/general$/)
		}
	})

	test('closes when activating About by keyboard', async ({authenticatedPage: page}) => {
		await page.goto('/')
		const header = page.locator('.navbar')
		const trigger = header.locator('.username-dropdown-trigger')
		const aboutDialog = page.getByRole('dialog').filter({has: page.getByText('About', {exact: true})})

		await trigger.press('Enter')
		await header.getByRole('link', {name: 'About', exact: true}).press('Enter')
		await expect(aboutDialog).toBeVisible()
		await expect(trigger).toHaveAttribute('aria-expanded', 'false')
		await page.keyboard.press('Escape')
		await expect(aboutDialog).not.toBeVisible()
		await expect(trigger).toHaveAttribute('aria-expanded', 'false')
	})

	test('closes when an external policy opens in a new tab', async ({authenticatedPage: page}) => {
		const policyUrl = 'https://legal.example.test/privacy'
		await page.context().route(policyUrl, route => route.fulfill({body: 'Test privacy policy'}))
		await page.route('**/api/v2/info', async route => {
			const response = await route.fetch()
			const info = await response.json()
			await route.fulfill({response, json: {...info, legal: {links: [{text: 'Privacy Policy', url: policyUrl}]}}})
		})
		await page.goto('/')
		const header = page.locator('.navbar')
		const trigger = header.locator('.username-dropdown-trigger')

		await trigger.click()
		const [policyPage] = await Promise.all([
			page.waitForEvent('popup'),
			header.getByRole('link', {name: 'Privacy Policy', exact: true}).click(),
		])
		await expect(policyPage).toHaveURL(policyUrl)
		await expect(trigger).toHaveAttribute('aria-expanded', 'false')
		await policyPage.close()
	})

	test('still closes with the trigger and with an outside click', async ({authenticatedPage: page}) => {
		await page.goto('/')
		const trigger = page.locator('.navbar .username-dropdown-trigger')

		await trigger.click()
		await expect(trigger).toHaveAttribute('aria-expanded', 'true')
		await trigger.click()
		await expect(trigger).toHaveAttribute('aria-expanded', 'false')

		await trigger.click()
		await expect(trigger).toHaveAttribute('aria-expanded', 'true')
		await page.getByRole('textbox', {name: 'Add a task…'}).click()
		await expect(trigger).toHaveAttribute('aria-expanded', 'false')
	})
})
