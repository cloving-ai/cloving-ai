module Slug
  DEFAULT_SEP = "-".freeze

  def self.normalize(text, max_length: nil)
    slug = text.to_s.downcase.gsub(/[^a-z0-9]+/, DEFAULT_SEP).gsub(/\A-+|-+\z/, "")
    if max_length
      slug = slug[0, max_length].to_s.sub(/-+\z/, "")
    end
    slug
  end
end
