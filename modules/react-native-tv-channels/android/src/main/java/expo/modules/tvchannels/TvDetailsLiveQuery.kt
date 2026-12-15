package expo.modules.tvchannels

import android.content.Context
import android.os.Handler
import android.os.Looper
import com.facebook.react.ReactApplication
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.jstasks.HeadlessJsTaskEventListener
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Runs one launcher request on behalf of [TvDetailsProvider] - the details of a card, or
 * the next page of a row - by running the `TvProgramDetails` headless JS task, keyed by
 * the request (a card's intent URI, or `more:<channel>:<page>`) - the film page sits behind the same bot check
 * and cookie jar as everything else, which only the bundle knows how to get through.
 *
 * Same shape as the TV search live query: the provider blocks its binder thread until
 * the task publishes (which also keeps the process from being frozen before the JS
 * runtime is up), one task runs at a time, and a newer request replaces the one still
 * waiting to start - the launcher asks for whichever card focus rests on, and a card
 * the user has moved past is not worth a page load.
 */
internal object TvDetailsLiveQuery : HeadlessJsTaskEventListener {
  /** Must match the name the JS side registers with `AppRegistry.registerHeadlessTask`. */
  private const val TASK_KEY = "TvProgramDetails"

  private const val TASK_TIMEOUT_MS = 60L * 1000

  private val handler = Handler(Looper.getMainLooper())
  private val lock = Any()

  private var applicationContext: Context? = null
  private var pendingUri: String? = null
  private var taskContext: HeadlessJsTaskContext? = null
  private var runningTaskId: Int? = null
  private var runningUri: String? = null

  private val waiters = mutableMapOf<String, MutableSet<CountDownLatch>>()

  /** Details published per intent URI; read once by the waiters that asked for them. */
  private val results = mutableMapOf<String, String>()

  private val runPendingTask = Runnable { runPending() }

  /**
   * Loads the details of the card opened by [intentUri] and blocks until they are
   * published or [timeoutMs] passes. Never call it from the main thread.
   *
   * @return the details JSON, or null when nothing was published in time.
   */
  fun await(context: Context, intentUri: String, timeoutMs: Long): String? {
    val latch = CountDownLatch(1)

    synchronized(lock) {
      waiters.getOrPut(intentUri) { mutableSetOf() }.add(latch)
    }

    request(context, intentUri)

    try {
      latch.await(timeoutMs, TimeUnit.MILLISECONDS)
    } catch (e: InterruptedException) {
      Thread.currentThread().interrupt()
    }

    return synchronized(lock) {
      val latches = waiters[intentUri]

      latches?.remove(latch)

      if (latches.isNullOrEmpty()) {
        waiters.remove(intentUri)

        results.remove(intentUri)
      } else {
        results[intentUri]
      }
    }
  }

  /** Called by the JS task through the module once the page is parsed (empty when it failed). */
  fun publish(intentUri: String, details: String) {
    val latches = synchronized(lock) {
      if (details.isNotEmpty()) {
        results[intentUri] = details
      }

      waiters[intentUri]?.toList()
    } ?: return

    latches.forEach { it.countDown() }
  }

  private fun release(intentUri: String) {
    val latches = synchronized(lock) { waiters[intentUri]?.toList() } ?: return

    latches.forEach { it.countDown() }
  }

  private fun request(context: Context, intentUri: String) {
    val superseded = synchronized(lock) {
      applicationContext = context.applicationContext

      val previous = pendingUri

      pendingUri = intentUri

      previous?.takeIf { it != intentUri }
    }

    superseded?.let { release(it) }

    handler.removeCallbacks(runPendingTask)
    handler.post(runPendingTask)
  }

  private fun runPending() {
    val (context, intentUri) = synchronized(lock) {
      if (runningTaskId != null) {
        return
      }

      val context = applicationContext ?: return
      val intentUri = pendingUri ?: return

      pendingUri = null

      context to intentUri
    }

    val reactHost = (context as? ReactApplication)?.reactHost

    if (reactHost == null) {
      release(intentUri)

      return
    }

    val reactContext = reactHost.currentReactContext

    if (reactContext != null) {
      startTask(reactContext, intentUri)

      return
    }

    reactHost.addReactInstanceEventListener(object : ReactInstanceEventListener {
      override fun onReactContextInitialized(context: ReactContext) {
        reactHost.removeReactInstanceEventListener(this)
        startTask(context, intentUri)
      }
    })
    reactHost.start()
  }

  private fun startTask(reactContext: ReactContext, intentUri: String) {
    val context = HeadlessJsTaskContext.getInstance(reactContext)

    synchronized(lock) {
      taskContext = context
    }

    context.addTaskEventListener(this)

    handler.post {
      val taskId = context.startTask(
        HeadlessJsTaskConfig(
          TASK_KEY,
          Arguments.createMap().apply { putString("key", intentUri) },
          TASK_TIMEOUT_MS,
          // the launcher can ask while the app is open
          true
        )
      )

      synchronized(lock) {
        runningTaskId = taskId
        runningUri = intentUri
      }
    }
  }

  override fun onHeadlessJsTaskStart(taskId: Int) = Unit

  override fun onHeadlessJsTaskFinish(taskId: Int) {
    val (finishedUri, hasPending) = synchronized(lock) {
      if (taskId != runningTaskId) {
        return
      }

      val finishedUri = runningUri

      taskContext?.removeTaskEventListener(this)
      taskContext = null
      runningTaskId = null
      runningUri = null

      finishedUri to (pendingUri != null)
    }

    // published or not, the wait is over
    finishedUri?.let { release(it) }

    if (hasPending) {
      handler.post(runPendingTask)
    }
  }
}
