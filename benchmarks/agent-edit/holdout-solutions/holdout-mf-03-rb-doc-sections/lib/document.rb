require_relative "heading"

class Document
  attr_reader :headings

  def initialize
    @headings = []
    @slug_counts = Hash.new(0)
  end

  def add_heading(level, title)
    base = Heading.slugify(title)
    @slug_counts[base] += 1
    slug = @slug_counts[base] == 1 ? base : "#{base}-#{@slug_counts[base]}"
    @headings << Heading.new(level: level, title: title, slug: slug)
  end
end
