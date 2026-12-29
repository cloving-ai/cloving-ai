class Heading
  attr_reader :level, :title
  attr_reader :slug

  def initialize(level:, title:, slug: nil)
    @level = level
    @title = title
    @slug = slug || self.class.slugify(title)
  end

  def self.slugify(text)
    text.to_s.downcase.gsub(/[^a-z0-9]+/, "-").gsub(/\A-+|-+\z/, "")
  end
end
