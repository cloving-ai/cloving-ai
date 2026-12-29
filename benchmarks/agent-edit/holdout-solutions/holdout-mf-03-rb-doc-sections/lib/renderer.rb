require_relative "document"

module Renderer
  def self.toc(doc)
    doc.headings.map do |h|
      indent = "  " * [h.level - 1, 0].max
      "#{indent}- [#{h.title}](##{h.slug})"
    end.join("\n")
  end
end
