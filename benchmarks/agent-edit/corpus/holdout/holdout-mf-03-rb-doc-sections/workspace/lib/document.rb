require_relative "heading"

class Document
  attr_reader :headings

  def initialize
    @headings = []
  end

  def add_heading(level, title)
    @headings << Heading.new(level: level, title: title)
  end
end
