import SwiftUI
import BuybackKit

@main
struct BuybackApp: App {
    @StateObject private var model = AppModel()

    var body: some Scene {
        WindowGroup {
            TabView {
                NavigationStack { QuoteRootView() }
                    .tabItem { Label("估價", systemImage: "iphone.gen3") }
                NavigationStack { HistoryView() }
                    .tabItem { Label("估價紀錄", systemImage: "clock.arrow.circlepath") }
            }
            .environmentObject(model)
            .task { await model.loadCatalog() }
        }
    }
}
