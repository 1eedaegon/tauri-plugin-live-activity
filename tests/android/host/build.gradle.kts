// An app as a Tauri host has it, at the lowest compileSdk that the library asks for, built for release with R8
// (TP-ANDROID-27): checkReleaseAarMetadata reads the library's AAR metadata, and R8 reads its consumer rules.
plugins {
    id("com.android.application")
}

android {
    namespace = "io.github.eedaegon.liveactivity.host"
    compileSdk = 36
    defaultConfig {
        applicationId = "io.github.eedaegon.liveactivity.host"
        minSdk = 26
        targetSdk = 36
    }
    buildTypes {
        release {
            isMinifyEnabled = true
            signingConfig = signingConfigs.getByName("debug")
        }
    }
}

dependencies {
    implementation(project(":live-activity"))
}
