plugins {
    id("com.android.application")
}

/** P-X – lehký prohlížeč nad systémovým WebView. */
val appVersionCode = 1
val appVersionName = "1.0"

the<BasePluginExtension>().archivesName.set("P-X-$appVersionName")

android {
    namespace = "cz.peki.px"
    compileSdk = 36

    defaultConfig {
        applicationId = "cz.peki.px"
        minSdk = 26
        targetSdk = 36
        versionCode = appVersionCode
        versionName = appVersionName
    }

    signingConfigs {
        getByName("debug") {
            storeFile = rootProject.file("signing/px-debug.keystore")
            storePassword = "android"
            keyAlias = "androiddebugkey"
            keyPassword = "android"
        }
        // vydávací klíč: soubor je v repu, heslo jen v GitHub Secrets (PX_KEY_PASSWORD)
        val releasePw = System.getenv("PX_KEY_PASSWORD")
        if (!releasePw.isNullOrEmpty()) {
            create("release") {
                storeFile = rootProject.file("signing/px-release.p12")
                storeType = "pkcs12"
                storePassword = releasePw
                keyAlias = "pnet" // jméno klíče uvnitř souboru, bez hesla nejde změnit
                keyPassword = releasePw
            }
        }
    }

    buildTypes {
        getByName("release") {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            // bez hesla (mimo GitHub) zůstane nepodepsané
            signingConfig = signingConfigs.findByName("release")
        }
        // sestavení z CoGo: vlastní balíček s ladicím klíčem, na telefonu vedle verze z Releases
        getByName("debug") {
            applicationIdSuffix = ".debug"
        }
    }

    lint { checkReleaseBuilds = false }

    dependenciesInfo {
        includeInApk = false
        includeInBundle = false
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    // skripty vkládané před načtením stránky (No ads X, schované prvky)
    implementation("androidx.webkit:webkit:1.12.1")
    // čtení QR kódů v telefonu (Apache 2.0)
    implementation("com.google.zxing:core:3.5.3")
}
