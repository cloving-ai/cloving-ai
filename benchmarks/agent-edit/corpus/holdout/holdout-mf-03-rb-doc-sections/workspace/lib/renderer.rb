require_relative "document"

module Renderer
  def self.toc(doc)
    doc.headings.map { |h| "- #{h.title}" }.join("\n")
  end
end
