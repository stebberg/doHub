import SwiftUI

/// doHub for iPhone and iPad: the web app (the to-do lists, items and files), signed in with the foapps account.
@main
struct DoHubApp: App {
    @MainActor static let web = WebController(home: Session.hub, appTag: "doHub")

    var body: some Scene {
        WindowGroup {
            WebShell(controller: DoHubApp.web)
                .ignoresSafeArea()
                .onOpenURL { url in
                    if WebController.isOurs(url) { DoHubApp.web.open(url) }
                }
        }
    }
}
