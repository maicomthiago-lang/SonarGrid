plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.sonargrid.agent"
    compileSdk = 34

    buildFeatures {
        buildConfig = true
    }

    defaultConfig {
        applicationId = "com.sonargrid.agent"
        minSdk = 24
        targetSdk = 34
        versionCode = 28
        versionName = "3.4.21"

        val defaultServerUrl = (System.getenv("SONARGRID_SERVER_URL") ?: "")
            .trim()
            .trimEnd('/')
            .replace("\\", "\\\\")
            .replace("\"", "\\\"")
        val defaultAgentToken = (System.getenv("SONARGRID_AGENT_TOKEN") ?: "")
            .trim()
            .replace("\\", "\\\\")
            .replace("\"", "\\\"")
        val defaultGroupName = (System.getenv("SONARGRID_GROUP_NAME") ?: "Mobile")
            .trim()
            .ifBlank { "Mobile" }
            .replace("\\", "\\\\")
            .replace("\"", "\\\"")

        buildConfigField("String", "DEFAULT_SERVER_URL", "\"$defaultServerUrl\"")
        buildConfigField("String", "DEFAULT_AGENT_TOKEN", "\"$defaultAgentToken\"")
        buildConfigField("String", "DEFAULT_GROUP_NAME", "\"$defaultGroupName\"")
    }

    signingConfigs {
        getByName("debug") {
            val ksPath = System.getenv("SONARGRID_KEYSTORE_PATH")?.trim().orEmpty()
            val ksFile = if (ksPath.isNotEmpty()) file(ksPath) else file("${rootDir}/sonargrid.keystore")
            if (ksFile.exists()) {
                storeFile = ksFile
                storePassword = System.getenv("SONARGRID_KEYSTORE_PASS")?.ifBlank { null } ?: "android"
                keyAlias = System.getenv("SONARGRID_KEY_ALIAS")?.ifBlank { null } ?: "androiddebugkey"
                keyPassword = System.getenv("SONARGRID_KEY_PASS")?.ifBlank { null } ?: "android"
                enableV1Signing = true
                enableV2Signing = true
                enableV3Signing = true
            }
        }
    }

    buildTypes {
        debug {
            signingConfig = signingConfigs.getByName("debug")
        }
        release {
            signingConfig = signingConfigs.getByName("debug")
            isMinifyEnabled = false
            isShrinkResources = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.work:work-runtime-ktx:2.9.1")
}
