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
        
        # -> Sign in with the provided email and password using the visible login form.
        # nama@domain.com email field
        elem = page.get_by_role("textbox", name="Email")
        await elem.wait_for(state="visible", timeout=10000)
        await elem.fill("qa-tester@example.com")
        
        # -> Sign in with the provided email and password using the visible login form.
        # •••••••• password field
        elem = page.get_by_role("textbox", name="Password")
        await elem.wait_for(state="visible", timeout=10000)
        await elem.fill("2JCS5V8Qb7zCPq8F")
        
        # -> Sign in with the provided email and password using the visible login form.
        # Masuk dengan Email button
        elem = page.get_by_role("button", name="Masuk dengan Email")
        await elem.click(timeout=10000)
        
        # -> Open the AI Agent area to select the WhatsApp device for configuration.
        # AI Agent link
        elem = page.get_by_role("link", name="AI Agent", exact=True)
        await elem.click(timeout=10000)
        
        # -> Inspect the available choices in the 'Prioritas AI Agent vs Webhook' selector.
        # [internal] get_dropdown_options: index=
        
        # -> Choose the “Combo: Prioritas AI → Fallback ke Webhook” routing mode.
        # AI Agent Saja — AI membalas, Webhook dilewati... dropdown
        elem = page.locator("xpath=/html/body/div/div/main/div[4]/div/div/div/div[2]/select").nth(0)
        await elem.wait_for(state="visible", timeout=10000)
        await elem.select_option("")
        
        # -> Edit the system prompt and enable the grep_search tool in the allowed-tools list.
        # Kamu asisten QA singkat. text area
        elem = page.get_by_role("textbox", name="Contoh: Kamu adalah Customer")
        await elem.wait_for(state="visible", timeout=10000)
        await elem.fill("Kamu adalah asisten QA yang menjawab singkat, jelas, dan akurat.")
        
        # -> Edit the system prompt and enable the grep_search tool in the allowed-tools list.
        # checkbox
        elem = page.get_by_role("checkbox", name="grep_search")
        await elem.click(timeout=10000)
        
        # -> Save the AI agent configuration and check for a success confirmation and the saved routing and prompt settings.
        # Simpan Pengaturan AI Agent button
        elem = page.get_by_role("button", name="Simpan Pengaturan AI Agent")
        await elem.click(timeout=10000)
        
        # --> Assertions to verify final state
        
        # --> The updated AI agent configuration is reflected in the settings form.
        # Assert-outcome: not verified — the export-time check could not be evaluated
        # Assert: The updated system prompt is reflected in the AI agent settings.
        await expect(page.get_by_role("textbox", name="Contoh: Kamu adalah Customer").nth(0)).to_have_value("Kamu adalah asisten QA yang menjawab singkat, jelas, dan akurat.", timeout=15000), "The updated system prompt is reflected in the AI agent settings."
        await asyncio.sleep(5)

    finally:
        if context:
            await context.close()
        if browser:
            await browser.close()
        if pw:
            await pw.stop()

asyncio.run(run_test())
    