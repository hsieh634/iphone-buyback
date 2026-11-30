// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "BuybackKit",
    platforms: [.iOS(.v16), .macOS(.v13)],
    products: [
        .library(name: "BuybackKit", targets: ["BuybackKit"]),
    ],
    targets: [
        .target(name: "BuybackKit"),
        .testTarget(
            name: "BuybackKitTests",
            dependencies: ["BuybackKit"],
            resources: [.copy("Fixtures")]
        ),
    ]
)
