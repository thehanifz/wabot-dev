import asyncio
import re
from playwright import async_api
from playwright.async_api import expect

async def run_test():
    pw = None
    browser = None
    context = None

    try:
        # Start a Playwright session in asynchronous mode
        pw = await async_api.async_playwright().start()

        # Launch a Chromium browser in headless mode with custom arguments
        browser = await pw.chromium.launch(
            headless=True,
            args=[
                "--window-size=1280,720",
                "--disable-dev-shm-usage",
                "--ipc=host",
                "--single-process"
            ],
        )

        # Create a new browser context (like an incognito window)
        context = await browser.new_context()
        # Wider default timeout to match the agent's DOM-stability budget;
        # auto-waiting Playwright APIs (expect, locator.wait_for) inherit this.
        context.set_default_timeout(15000)

        # Open a new page in the browser context
        page = await context.new_page()

        # Interact with the page elements to simulate user flow
        # -> navigate
        await page.goto("http://localhost:3421/auth/login")
        try:
            await page.wait_for_load_state("domcontentloaded", timeout=5000)
        except Exception:
            pass
        
        # -> Enter the supplied QA email and password, then submit the email login form.
        # nama@domain.com email field
        elem = page.get_by_role("textbox", name="Email")
        await elem.wait_for(state="visible", timeout=10000)
        await elem.fill("qa-tester@example.com")
        
        # -> Enter the supplied QA email and password, then submit the email login form.
        # •••••••• password field
        elem = page.get_by_role("textbox", name="Password")
        await elem.wait_for(state="visible", timeout=10000)
        await elem.fill("2JCS5V8Qb7zCPq8F")
        
        # -> Enter the supplied QA email and password, then submit the email login form.
        # Masuk dengan Email button
        elem = page.get_by_role("button", name="Masuk dengan Email")
        await elem.click(timeout=10000)
        
        # -> Open My Devices to locate the WhatsApp device and its AI management option.
        # My Devices link
        elem = page.get_by_role("link", name="My Devices")
        await elem.click(timeout=10000)
        
        # -> Open AI Agent Studio using the “Buka AI Agent” link from device management.
        # Buka AI Agent link
        elem = page.get_by_role("link", name="Buka AI Agent")
        await elem.click(timeout=10000)
        
        # -> Turn off the currently enabled “Status AI” setting so it can be enabled again as a verified UI action.
        # checkbox
        elem = page.get_by_role("checkbox", name="Status AI")
        await elem.click(timeout=10000)
        
        # -> Enable the unchecked “Status AI” setting for QA Device 1.
        # checkbox
        elem = page.get_by_role("checkbox", name="Status AI")
        await elem.click(timeout=10000)
        
        # -> Save the AI Agent settings for QA Device 1 and verify the success confirmation and enabled status.
        # Simpan Pengaturan AI Agent button
        elem = page.get_by_role("button", name="Simpan Pengaturan AI Agent")
        await elem.click(timeout=10000)
        
        # --> Assertions to verify final state
        
        # --> AI is enabled for QA Device 1.
        # Assert-outcome: not verified — the export-time check could not be evaluated
        # Assert: The selected device is shown with AI enabled.
        await expect(page.get_by_label("Pilih Device:").nth(0)).to_contain_text("AI ON", timeout=15000), "The selected device is shown with AI enabled."
        await asyncio.sleep(5)

    finally:
        if context:
            await context.close()
        if browser:
            await browser.close()
        if pw:
            await pw.stop()

asyncio.run(run_test())
    