import { expect, test } from "@playwright/test";

test("login persists after refresh and API requests, without native authentication challenges", async ({ page, context }) => {
  const challenges: string[] = [];
  const errors: string[] = [];
  page.on("response", (response) => {
    if (response.headers()["www-authenticate"]) challenges.push(response.url());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "欢迎回到 PAI" })).toBeVisible();
  await page.getByLabel("密码", { exact: true }).fill("incorrect-browser-password");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("用户名或密码错误");
  await page.getByLabel("密码", { exact: true }).fill("browser-test-password");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "主导航" })).toBeVisible();
  const session = (await context.cookies()).find((cookie) => cookie.name === "pai_session");
  expect(session?.httpOnly).toBe(true);
  expect(await page.evaluate(() => document.cookie.includes("pai_session"))).toBe(false);
  await page.reload();
  await expect(page.getByRole("navigation", { name: "主导航" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "欢迎回到 PAI" })).toHaveCount(0);
  await page.getByRole("button", { name: /知识地图/ }).click();
  await expect(page.getByRole("textbox", { name: "搜索知识点" })).toBeVisible();
  await page.getByRole("button", { name: "退出登录", exact: true }).click();
  await expect(page.getByRole("heading", { name: "欢迎回到 PAI" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "欢迎回到 PAI" })).toBeVisible();
  expect(challenges).toEqual([]);
  expect(errors).toEqual([]);
});
