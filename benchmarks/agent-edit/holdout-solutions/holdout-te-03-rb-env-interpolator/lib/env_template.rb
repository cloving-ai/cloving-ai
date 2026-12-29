module EnvTemplate
  VAR_NAME = "[A-Z_][A-Z0-9_]*".freeze

  def self.render(template, env)
    pattern = /(\\?)\$\{(#{VAR_NAME})(?::-([^}]*))?\}/
    template.gsub(pattern) do
      escaped = Regexp.last_match(1)
      key = Regexp.last_match(2)
      default_val = Regexp.last_match(3)
      if escaped == "\\"
        default_val.nil? ? "${#{key}}" : "${#{key}:-#{default_val}}"
      else
        val = env[key]
        if val.nil? || val.empty?
          default_val.nil? ? "" : default_val
        else
          val
        end
      end
    end
  end
end
