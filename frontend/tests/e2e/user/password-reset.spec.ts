import {setupApiUrl} from '../../support/authenticateUser'
import {test, expect} from '../../support/fixtures'
import {UserFactory, type UserAttributes} from '../../factories/user'
import {TokenFactory, type TokenAttributes} from '../../factories/token'

test.beforeEach(async ({page}) => {
	await setupApiUrl(page)
})

test.describe('Password Reset', () => {
	test('Should allow requesting a reset link from the login page', async ({page}) => {
		const email = 'recovery@example.test'
		await UserFactory.create(1, {email})

		await page.goto('/login')
		await page.getByRole('link', {name: 'Forgot your password?'}).click()
		await expect(page).toHaveURL('/get-password-reset')
		await page.getByLabel('Email address').fill(email)
		await page.getByRole('button', {name: 'Send me a password reset link'}).click()

		await expect(page.getByText('Check your inbox!', {exact: false})).toBeVisible()
	})

	test('Should allow a user to reset their password with a valid token', async ({page}) => {
		const [user] = (await UserFactory.create(1)) as UserAttributes[]
		const tokenArray = await TokenFactory.create(1, {user_id: user.id as number, kind: 1})
		const token: TokenAttributes = tokenArray[0] as TokenAttributes

		await page.goto(`/#userPasswordReset=${token.token}`)
		await expect(page).toHaveURL(`/password-reset#userPasswordReset=${token.token}`)

		const newPassword = 'newSecurePassword123'
		await page.locator('input[id=password]').fill(newPassword)
		await page.locator('button').filter({hasText: 'Reset your password'}).click()

		await expect(page.locator('.message.success')).toContainText('The password was updated successfully.')
		await page.locator('.button').filter({hasText: 'Login'}).click()
		await expect(page).toHaveURL('/login')

		// Try to login with the new password
		await page.locator('input[id=username]').fill(user.username)
		await page.locator('input[id=password]').fill(newPassword)
		await page.locator('.button').filter({hasText: 'Login'}).click()
		await expect(page).toHaveURL('/')
	})

	test('Should show an error for an invalid token', async ({page}) => {
		// links from emails sent before the token moved to the fragment
		await page.goto('/?userPasswordReset=invalidtoken123')
		await expect(page).toHaveURL('/password-reset#userPasswordReset=invalidtoken123')

		// Attempt to reset password
		const newPassword = 'newSecurePassword123'
		await page.locator('input[id=password]').fill(newPassword)
		await page.locator('button').filter({hasText: 'Reset your password'}).click()

		await expect(page.locator('.message')).toContainText('Invalid password reset token.')
	})

	test('Should redirect to login if no token is present in query param when visiting /password-reset directly', async ({page}) => {
		await page.goto('/password-reset')
		// Wait for redirect to login page
		await expect(page).toHaveURL('/login')
	})

	test('Should redirect to login if userPasswordReset token is not present in query param when visiting root', async ({page}) => {
		await page.goto('/')
		await expect(page).toHaveURL('/login')
	})
})

test.describe('Password reset disabled', () => {
	test.beforeEach(async ({page}) => {
		// In the default test environment only the public capability is overridden.
		// An API launched with the flag off serves its real configuration.
		if (process.env.VIKUNJA_SERVICE_ENABLEPASSWORDRESET !== 'false') {
			await page.route('**/api/v2/info', async route => {
				const response = await route.fetch()
				const info = await response.json()
				info.auth.local.password_reset_enabled = false
				await route.fulfill({response, json: info})
			})
		}
	})

	test('hides the recovery link on the login page', async ({page}) => {
		await page.goto('/login')

		await expect(page.getByRole('button', {name: 'Login', exact: true})).toBeVisible()
		await expect(page.getByRole('link', {name: 'Forgot your password?'})).toHaveCount(0)
	})

	for (const [path, destination] of [
		['/get-password-reset', '/get-password-reset'],
		['/password-reset', '/password-reset'],
		['/password-reset#userPasswordReset=old-token', '/password-reset#userPasswordReset=old-token'],
		['/#userPasswordReset=old-token', '/password-reset#userPasswordReset=old-token'],
		['/?userPasswordReset=old-token', '/password-reset#userPasswordReset=old-token'],
	]) {
		test(`shows a disabled notice for ${path}`, async ({page}) => {
			await page.goto(path)

			await expect(page).toHaveURL(destination)
			await expect(page.getByText('Password reset is disabled on this instance.')).toBeVisible()
			await expect(page.locator('form')).toHaveCount(0)
			await page.getByRole('link', {name: 'Login', exact: true}).click()
			await expect(page).toHaveURL('/login')
		})
	}
})
