package com.github.gotify

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Base64
import androidx.annotation.DrawableRes
import androidx.appcompat.content.res.AppCompatResources
import androidx.core.graphics.drawable.toBitmap
import androidx.core.graphics.drawable.toDrawable
import coil.ImageLoader
import coil.annotation.ExperimentalCoilApi
import coil.decode.DataSource
import coil.decode.SvgDecoder
import coil.disk.DiskCache
import coil.executeBlocking
import coil.fetch.DrawableResult
import coil.fetch.Fetcher
import coil.request.ErrorResult
import coil.request.ImageRequest
import coil.request.Options
import coil.request.SuccessResult
import com.github.gotify.api.CertUtils
import com.github.gotify.client.model.Application
import java.io.IOException
import okhttp3.OkHttpClient
import org.tinylog.kotlin.Logger

object CoilInstance {
    // Untrusted message images never inherit server authentication, client certificates or TLS exceptions.
    private var remoteLoader: ImageLoader? = null

    @Synchronized
    fun remote(context: Context): ImageLoader {
        return remoteLoader ?: ImageLoader.Builder(context.applicationContext)
            .okHttpClient(OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).build())
            .diskCache(null)
            .build().also { remoteLoader = it }
    }

    fun getRemoteImageFromUrl(context: Context, url: String): Bitmap {
        require(InboxPreferences.safeWebUrl(url))
        val result = remote(context).executeBlocking(ImageRequest.Builder(context).data(url).build())
        return (result as? SuccessResult)?.drawable?.toBitmap()
            ?: throw IOException("Remote image unavailable")
    }

    private val holders = mutableMapOf<String, Pair<SSLSettings, ImageLoader>>()

    @Throws(IOException::class)
    fun getImageFromUrl(
        context: Context,
        url: String?,
        @DrawableRes placeholder: Int = R.drawable.ic_placeholder,
        profileId: String = Settings.activeProfile(context)
    ): Bitmap {
        val request = ImageRequest.Builder(context).data(url).build()

        return when (val result = get(context, profileId).executeBlocking(request)) {
            is SuccessResult -> result.drawable.toBitmap()
            is ErrorResult -> {
                Logger.error { "Could not load image" }
                AppCompatResources.getDrawable(context, placeholder)!!.toBitmap()
            }
        }
    }

    fun getIcon(context: Context, app: Application?, profileId: String = Settings.activeProfile(context)): Bitmap {
        if (app == null) {
            return BitmapFactory.decodeResource(context.resources, R.drawable.gotify)
        }
        val baseUrl = Settings(context, profileId).url
        return getImageFromUrl(
            context,
            InboxPreferences.safeAppImage("$baseUrl/", app.image),
            R.drawable.gotify, profileId
        )
    }

    @OptIn(ExperimentalCoilApi::class)
    fun evict(context: Context) {
        try {
            get(context).apply {
                diskCache?.clear()
                memoryCache?.clear()
            }
        } catch (e: IOException) {
            Logger.error(e, "Problem evicting Coil cache")
        }
    }

    @Synchronized
    fun get(context: Context, profileId: String = Settings.activeProfile(context)): ImageLoader {
        val settings = Settings(context, profileId)
        val key = settings.sslSettings()
        val copy = holders[profileId]
        if (copy != null && copy.first == key) return copy.second
        copy?.second?.shutdown()
        return (key to makeImageLoader(context, profileId, key)).also { holders[profileId] = it }.second
    }

    private fun makeImageLoader(
        context: Context,
        profileId: String,
        sslSettings: SSLSettings
    ): ImageLoader {
        val builder = OkHttpClient
            .Builder()
            .followRedirects(false)
            .followSslRedirects(false)
        CertUtils.applySslSettings(builder, sslSettings)
        val loader = ImageLoader.Builder(context)
            .okHttpClient(builder.build())
            .diskCache {
                DiskCache.Builder()
                    .directory(context.cacheDir.resolve("coil-cache-$profileId"))
                    .build()
            }
            .components {
                add(SvgDecoder.Factory())
                add(DataDecoderFactory())
            }
            .build()
        return loader
    }
}

class DataDecoderFactory : Fetcher.Factory<Uri> {
    override fun create(data: Uri, options: Options, imageLoader: ImageLoader): Fetcher? {
        if (!data.scheme.equals("data", ignoreCase = true)) {
            return null
        }

        val uri = data.toString()
        val imageDataBytes = data.toString().substring(uri.indexOf(",") + 1)
        val bytes = Base64.decode(imageDataBytes.toByteArray(), Base64.DEFAULT)
        val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)

        if (bitmap == null) {
            val show = if (uri.length > 50) uri.take(50) + "..." else uri
            val malformed = RuntimeException("Malformed data uri: $show")
            Logger.error(malformed) { "Could not load image" }
            return null
        }

        return Fetcher {
            DrawableResult(
                drawable = bitmap.toDrawable(options.context.resources),
                isSampled = false,
                dataSource = DataSource.MEMORY
            )
        }
    }
}
