package expo.modules.tvchannels

import android.content.ContentProvider
import android.content.ContentValues
import android.content.pm.PackageManager
import android.database.Cursor
import android.net.Uri
import android.os.Binder
import android.os.Build
import android.os.Bundle

/**
 * Lets the CinemaHome launcher ask for the details of one card when focus rests on it,
 * instead of every card's film page being loaded up front:
 * `call(authority, "details", <program intent URI>, null)` returns a bundle with
 * `details` (the JSON published as the program's internal provider data) or an empty one.
 * `call(authority, "more", <channel provider id>, {page})` appends that page of the row to
 * the channel and returns `added` (how many cards it brought).
 *
 * Exported, so the caller is checked, since each call costs a page load with the signed-in
 * session: only the launcher package signed with its own (pinned) key is answered - it is
 * built with a different key than this app.
 */
class TvDetailsProvider : ContentProvider() {
  companion object {
    private const val METHOD_DETAILS = "details"
    private const val KEY_DETAILS = "details"
    private const val METHOD_MORE = "more"
    private const val KEY_PAGE = "page"
    private const val KEY_ADDED = "added"
    private const val FILM_URI_PREFIX = "lumen://film/"
    private const val TIMEOUT_MS = 20L * 1000
    private const val LAUNCHER_PACKAGE = "tv.cinemahome"
    private const val LAUNCHER_CERT_SHA256 = "fb4919d3b79f3487e1183990bfa81f612eb39b3ccdcc538e6dfa864f699bc2c3"
  }

  override fun onCreate() = true

  override fun call(method: String, arg: String?, extras: Bundle?): Bundle? {
    val context = context ?: return null

    val key = when {
      arg == null -> return null
      method == METHOD_DETAILS && arg.startsWith(FILM_URI_PREFIX) -> arg
      // the next page of a row: arg is the channel's provider id
      method == METHOD_MORE && extras != null -> "more:$arg:${extras.getInt(KEY_PAGE)}"
      else -> return null
    }

    if (!isLauncher(context.packageManager)) {
      throw SecurityException("Only the CinemaHome launcher may ask for details")
    }

    val result = TvDetailsLiveQuery.await(context, key, TIMEOUT_MS)

    return Bundle().apply { result?.let { putString(if (method == METHOD_MORE) KEY_ADDED else KEY_DETAILS, it) } }
  }

  private fun isLauncher(pm: PackageManager): Boolean {
    if (callingPackage != LAUNCHER_PACKAGE || Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
      return false
    }

    val cert = LAUNCHER_CERT_SHA256.chunked(2).map { it.toInt(16).toByte() }.toByteArray()

    return pm.hasSigningCertificate(Binder.getCallingUid(), cert, PackageManager.CERT_INPUT_SHA256)
  }

  override fun query(uri: Uri, projection: Array<String>?, selection: String?, selectionArgs: Array<String>?, sortOrder: String?): Cursor? = null

  override fun getType(uri: Uri): String? = null

  override fun insert(uri: Uri, values: ContentValues?): Uri? = null

  override fun delete(uri: Uri, selection: String?, selectionArgs: Array<String>?) = 0

  override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<String>?) = 0
}
