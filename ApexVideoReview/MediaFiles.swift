import CoreTransferable
import Foundation
import UniformTypeIdentifiers

enum MediaFiles {
    static func newURL(named name: String) throws -> URL {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("ApexVideoReview", isDirectory: true)
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory.appendingPathComponent(name)
    }

    static func copy(_ source: URL) throws -> URL {
        let local = try newURL(named: source.lastPathComponent)
        do {
            try FileManager.default.copyItem(at: source, to: local)
            return local
        } catch {
            remove(local)
            throw error
        }
    }

    static func importFromFiles(_ source: URL) async throws -> URL {
        try await Task.detached(priority: .userInitiated) {
            let hasAccess = source.startAccessingSecurityScopedResource()
            defer { if hasAccess { source.stopAccessingSecurityScopedResource() } }
            var result: Result<URL, Error>?
            var coordinationError: NSError?
            NSFileCoordinator().coordinate(readingItemAt: source, error: &coordinationError) { readableURL in
                result = Result { try copy(readableURL) }
            }
            if let coordinationError { throw coordinationError }
            guard let result else { throw CocoaError(.fileReadUnknown) }
            return try result.get()
        }.value
    }

    static func remove(_ local: URL) {
        try? FileManager.default.removeItem(at: local.deletingLastPathComponent())
    }
}

struct ImportedMovie: Transferable {
    let url: URL

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .movie) { received in
            ImportedMovie(url: try MediaFiles.copy(received.file))
        }
    }
}
