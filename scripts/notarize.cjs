const path = require('node:path')

exports.default = async function notarizeApp(context) {
  const { electronPlatformName, appOutDir } = context
  if (electronPlatformName !== 'darwin') return

  const appleId = process.env.APPLE_ID
  const appleIdPassword = process.env.APPLE_APP_SPECIFIC_PASSWORD
  const teamId = process.env.APPLE_TEAM_ID
  const apiKey = process.env.APPLE_API_KEY
  const apiKeyId = process.env.APPLE_API_KEY_ID
  const apiIssuer = process.env.APPLE_API_ISSUER

  const hasPasswordAuth = Boolean(appleId && appleIdPassword && teamId)
  const hasApiKeyAuth = Boolean(apiKey && apiKeyId && apiIssuer)

  if (!hasPasswordAuth && !hasApiKeyAuth) {
    console.log('[notarize] Apple credentials not set — skipping notarization (unsigned beta build).')
    return
  }

  const { notarize } = require('@electron/notarize')
  const appName = context.packager.appInfo.productFilename
  const appPath = path.join(appOutDir, `${appName}.app`)

  console.log(`[notarize] Notarizing ${appPath} ...`)
  if (hasApiKeyAuth) {
    await notarize({
      appPath,
      appleApiKey: apiKey,
      appleApiKeyId: apiKeyId,
      appleApiIssuer: apiIssuer,
    })
  } else {
    await notarize({
      appPath,
      appleId,
      appleIdPassword,
      teamId,
    })
  }
  console.log('[notarize] Notarization complete.')
}
